import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { workflowSchema, type WorkflowInput } from '../../../packages/contracts/src/index.js';
import { transaction } from './database.js';
import { HttpError } from './errors.js';
import { listSchema, decodeCursor, page } from './pagination.js';
interface WorkflowRow extends pg.QueryResultRow {
  id: string;
  name: string;
  created_at: Date;
  status: string;
}
async function createWorkflow(
  client: pg.PoolClient,
  project: string,
  input: WorkflowInput,
  root?: string,
) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [project]);
  const queue = await client.query('SELECT id FROM queues WHERE id=$1 AND project_id=$2', [
    input.queue_id,
    project,
  ]);
  if (!queue.rowCount) throw new HttpError(404, 'queue_not_found', 'Queue not found');
  const active = await client.query<{ count: string }>(
    "SELECT count(*) FROM jobs WHERE project_id=$1 AND status IN ('PENDING','READY','RUNNING','RETRY_WAIT','CANCEL_REQUESTED')",
    [project],
  );
  if (Number(active.rows[0]!.count) + input.nodes.length > 10000)
    throw new HttpError(429, 'project_quota', 'Project active-job quota exceeded');
  const {
    rows: [workflow],
  } = await client.query<WorkflowRow>(
    'INSERT INTO workflows(project_id,name,root_workflow_id) VALUES($1,$2,$3) RETURNING *',
    [project, input.name, root ?? null],
  );
  // Keep the project quota lock for two set-based inserts even at the 200-node,
  // 2,000-edge limit. Both inserts and their outbox triggers commit together.
  const nodes = input.nodes.map((node) => ({ ...node, id: randomUUID() }));
  const ids = new Map(nodes.map((node) => [node.key, node.id]));
  const edges = input.edges.map((edge) => ({
    parent_id: ids.get(edge.from),
    child_id: ids.get(edge.to),
  }));
  await client.query(
    `INSERT INTO jobs(id,project_id,queue_id,workflow_id,node_key,type,payload,priority,
                       max_attempts,timeout_ms,available_at,status)
     SELECT id,$1,$2,$3,key,type,payload,priority,max_attempts,timeout_ms,
            COALESCE(available_at,now()),'PENDING'
     FROM jsonb_to_recordset($4::jsonb) AS n(id uuid,key text,type text,payload jsonb,
          priority int,max_attempts int,timeout_ms int,available_at timestamptz)`,
    [project, input.queue_id, workflow!.id, JSON.stringify(nodes)],
  );
  if (edges.length)
    await client.query(
      `INSERT INTO workflow_edges(workflow_id,parent_id,child_id)
       SELECT $1,parent_id,child_id FROM jsonb_to_recordset($2::jsonb) AS e(parent_id uuid,child_id uuid)`,
      [workflow!.id, JSON.stringify(edges)],
    );
  await client.query(
    "INSERT INTO audit_events(project_id,action,resource_id) VALUES($1,'workflow.create',$2)",
    [project, workflow!.id],
  );
  return workflow!;
}
export function workflowsRouter(pool: pg.Pool) {
  const router = Router();
  router.post('/', async (req, res) => {
    const input = workflowSchema.parse(req.body);
    const data = await transaction(pool, (client) =>
      createWorkflow(client, res.locals.project.id, input),
    );
    res.status(201).json({ data });
  });
  router.get('/', async (req, res) => {
    const filter = listSchema.parse(req.query);
    const cursor = decodeCursor(filter.cursor);
    if (filter.status)
      z.enum(['DRAFT', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED']).parse(filter.status);
    const result = await pool.query<WorkflowRow>(
      `SELECT f.*,f.created_at::text AS cursor_created_at,count(j.id)::integer AS total_nodes,count(j.id) FILTER(WHERE j.status='COMPLETED')::integer AS completed_nodes
   FROM workflows f LEFT JOIN jobs j ON j.workflow_id=f.id WHERE f.project_id=$1 AND ($2::text IS NULL OR f.status=$2)
   AND ($3::timestamptz IS NULL OR (f.created_at,f.id)<($3::timestamptz,$4::uuid))
   AND ($5::text IS NULL OR strpos(lower(f.name),lower($5))>0 OR starts_with(f.id::text,lower($5)))
   AND ($6::uuid IS NULL OR j.queue_id=$6)
   GROUP BY f.id ORDER BY f.created_at DESC,f.id DESC LIMIT $7`,
      [
        res.locals.project.id,
        filter.status ?? null,
        cursor?.created_at ?? null,
        cursor?.id ?? null,
        filter.q ?? null,
        filter.queue_id ?? null,
        filter.limit + 1,
      ],
    );
    res.json(page(result.rows, filter.limit));
  });
  router.get('/:id', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const {
      rows: [workflow],
    } = await pool.query(
      `SELECT f.*,
         (SELECT json_agg(n ORDER BY n.created_at,n.node_key) FROM (
           SELECT id,node_key,type,status,queue_id,priority,max_attempts,timeout_ms,payload,
                  available_at,created_at,finished_at FROM jobs WHERE workflow_id=f.id
         ) n) AS nodes,
         COALESCE((SELECT json_agg(json_build_object('parent_id',e.parent_id,'child_id',e.child_id)
                    ORDER BY e.parent_id,e.child_id) FROM workflow_edges e WHERE e.workflow_id=f.id),
                  '[]'::json) AS edges
       FROM workflows f WHERE f.id=$1 AND f.project_id=$2`,
      [id, res.locals.project.id],
    );
    if (!workflow) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
    res.json({ data: workflow });
  });
  router.post('/:id/run', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const state = await transaction(pool, async (client) => {
      const {
        rows: [workflow],
      } = await client.query('SELECT * FROM workflows WHERE id=$1 AND project_id=$2 FOR UPDATE', [
        id,
        res.locals.project.id,
      ]);
      if (!workflow) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
      if (workflow.status !== 'DRAFT')
        throw new HttpError(409, 'workflow_state', 'Only draft workflows can start');
      await client.query("UPDATE workflows SET status='RUNNING' WHERE id=$1", [id]);
      await client.query(
        "INSERT INTO audit_events(project_id,action,resource_id) VALUES($1,'workflow.run',$2)",
        [res.locals.project.id, id],
      );
      return 'RUNNING';
    });
    res.status(202).json({ data: { id, status: state } });
  });
  router.post('/:id/cancel', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    await transaction(pool, async (client) => {
      // Serialize with maintenance before taking workflow or job locks.
      await client.query('SELECT pg_advisory_xact_lock(8761234001)');
      const {
        rows: [workflow],
      } = await client.query('SELECT * FROM workflows WHERE id=$1 AND project_id=$2 FOR UPDATE', [
        id,
        res.locals.project.id,
      ]);
      if (!workflow) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
      await client.query(
        `SELECT cancel_job($1::uuid, id)
         FROM (SELECT id FROM jobs WHERE workflow_id=$2 ORDER BY id) AS targets`,
        [res.locals.project.id, id],
      );
      if (workflow.status === 'DRAFT')
        await client.query("UPDATE workflows SET status='CANCELLED' WHERE id=$1", [id]);
    });
    res.status(202).json({ data: { id } });
  });
  router.post('/:id/retry', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const workflow = await transaction(pool, async (client) => {
      const {
        rows: [previous],
      } = await client.query('SELECT * FROM workflows WHERE id=$1 AND project_id=$2', [
        id,
        res.locals.project.id,
      ]);
      if (!previous) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
      if (!['COMPLETED', 'FAILED', 'CANCELLED'].includes(previous.status))
        throw new HttpError(409, 'workflow_state', 'Only terminal workflows can be retried');
      const nodes = await client.query(
        'SELECT * FROM jobs WHERE workflow_id=$1 ORDER BY node_key',
        [id],
      );
      const edges = await client.query(
        'SELECT p.node_key AS "from",c.node_key AS "to" FROM workflow_edges e JOIN jobs p ON p.id=e.parent_id JOIN jobs c ON c.id=e.child_id WHERE e.workflow_id=$1',
        [id],
      );
      const input = workflowSchema.parse({
        name: previous.name,
        queue_id: nodes.rows[0]!.queue_id,
        nodes: nodes.rows.map((node) => ({
          key: node.node_key,
          type: node.type,
          payload: node.payload,
          priority: node.priority,
          max_attempts: node.max_attempts,
          timeout_ms: node.timeout_ms,
          // Keep the schedule for unstarted nodes. A previous attempt's retry
          // backoff belongs to that execution alone.
          available_at: node.attempt_no === 0 ? node.available_at.toISOString() : undefined,
        })),
        edges: edges.rows,
      });
      return createWorkflow(
        client,
        res.locals.project.id,
        input,
        previous.root_workflow_id ?? previous.id,
      );
    });
    res.status(201).json({ data: workflow });
  });
  router.get('/:id/attempts', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const owned = await pool.query('SELECT id FROM workflows WHERE id=$1 AND project_id=$2', [
      id,
      res.locals.project.id,
    ]);
    if (!owned.rowCount) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
    const result = await pool.query(
      `SELECT a.*,j.node_key FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.workflow_id=$1 ORDER BY a.assigned_at LIMIT 500`,
      [id],
    );
    res.json({ data: result.rows });
  });
  router.get('/:id/executions', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const filter = listSchema.pick({ limit: true, cursor: true }).parse(req.query);
    const cursor = decodeCursor(filter.cursor);
    const {
      rows: [workflow],
    } = await pool.query(
      'SELECT id,root_workflow_id FROM workflows WHERE id=$1 AND project_id=$2',
      [id, res.locals.project.id],
    );
    if (!workflow) throw new HttpError(404, 'workflow_not_found', 'Workflow not found');
    const root = workflow.root_workflow_id ?? workflow.id;
    const result = await pool.query<WorkflowRow>(
      `SELECT f.*,f.created_at::text AS cursor_created_at,count(j.id)::integer AS total_nodes,count(j.id) FILTER(WHERE j.status='COMPLETED')::integer AS completed_nodes
   FROM workflows f LEFT JOIN jobs j ON j.workflow_id=f.id WHERE f.project_id=$1 AND (f.id=$2 OR f.root_workflow_id=$2)
   AND ($3::timestamptz IS NULL OR (f.created_at,f.id)<($3::timestamptz,$4::uuid)) GROUP BY f.id ORDER BY f.created_at DESC,f.id DESC LIMIT $5`,
      [
        res.locals.project.id,
        root,
        cursor?.created_at ?? null,
        cursor?.id ?? null,
        filter.limit + 1,
      ],
    );
    res.json(page(result.rows, filter.limit));
  });
  return router;
}
