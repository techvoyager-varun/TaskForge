import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { runRemote } from '../../apps/web/src/reports/remote.js';
import type { ReportProgress } from '../../apps/web/src/reports/model.js';
import { workflowSchema } from '../../packages/contracts/src/index.js';

const token = 'tf_' + '1'.repeat(64);
const queue = randomUUID();
const workflow = randomUUID();
const path = '/workflows/' + workflow;
const input = {
  groups: [
    { name: 'Health', cents: [105, 100, -25] },
    { name: 'Home', cents: [333] },
  ],
};
const jobs = ['category_0', 'category_1', 'total'].map((node_key, index) => ({
  id: randomUUID(),
  node_key,
  workflow_id: workflow,
  type: 'sum',
  status: 'COMPLETED',
  result: { sum: [180, 333, 513][index] },
  worker_id: randomUUID(),
  attempt_no: index + 1,
}));
const response = (data: unknown) => Response.json({ data });

function mockProject(
  t: TestContext,
  route: (path: string, init: RequestInit) => Response | undefined,
) {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const endpoint = url.slice('/api/v1'.length);
    requests.push(init.method + ' ' + endpoint);
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + token);
    init.signal?.throwIfAborted();
    const custom = route(endpoint, init);
    if (custom) return custom;
    if (endpoint === '/queues') return response([{ id: queue }, { id: randomUUID() }]);
    if (endpoint === '/workflows') return response({ id: workflow, status: 'DRAFT' });
    if (endpoint === path + '/run') return response({ id: workflow, status: 'RUNNING' });
    if (endpoint === path) return response({ id: workflow, status: 'COMPLETED', nodes: jobs });
    const job = jobs.find((entry) => endpoint === '/jobs/' + entry.id);
    assert.ok(job, 'Unexpected request to ' + endpoint);
    return response(job);
  });
  return requests;
}

test('connected report submits an anonymous sum DAG and reads each completed job once in input order', async (t) => {
  let polls = 0;
  let submitted: unknown;
  const requests = mockProject(t, (endpoint, init) => {
    if (endpoint === '/workflows') submitted = JSON.parse(String(init.body));
    if (endpoint === path) {
      polls++;
      const nodes = jobs.map(({ id, node_key, type, status }, i) => ({
        id,
        node_key,
        type,
        status: polls === 1 && i > 0 ? (i === 1 ? 'RUNNING' : 'PENDING') : status,
      }));
      return response({
        id: workflow,
        status: polls === 1 ? 'RUNNING' : 'COMPLETED',
        nodes: nodes.reverse(),
      });
    }
  });
  const updates: ReportProgress[] = [];
  const progress = await runRemote(
    input,
    token,
    (next) => updates.push(next),
    new AbortController().signal,
  );
  workflowSchema.parse(submitted);
  assert.deepEqual(submitted, {
    name: 'Expense report',
    queue_id: queue,
    nodes: [
      { key: 'category_0', type: 'sum', payload: { numbers: [105, 100, -25] } },
      { key: 'category_1', type: 'sum', payload: { numbers: [333] } },
      { key: 'total', type: 'sum', payload: { numbers: [105, 100, -25, 333] } },
    ],
    edges: [
      { from: 'category_0', to: 'total' },
      { from: 'category_1', to: 'total' },
    ],
  });
  assert.deepEqual(
    requests.filter((call) => call.startsWith('POST')),
    ['POST /workflows', 'POST ' + path + '/run'],
  );
  assert.deepEqual(
    requests.filter((call) => call.startsWith('GET /jobs/')),
    jobs.map(({ id }) => 'GET /jobs/' + id),
  );
  assert.deepEqual(
    updates[1]?.jobs.map((job) => job.status),
    ['COMPLETED', 'RUNNING', 'PENDING'],
  );
  assert.equal(updates[1]?.jobs[0]?.cents, 180);
  assert.deepEqual(progress, {
    workflowId: workflow,
    jobs: jobs.map((job) => ({
      key: job.node_key,
      status: job.status,
      cents: job.result.sum,
      worker: job.worker_id,
      attempts: job.attempt_no,
    })),
  });
  assert.deepEqual(updates.at(-1), progress);
});

test('invalid amounts, overflow, category and payload limits fail before creating jobs', async (t) => {
  const requests = mockProject(t, () => undefined);
  const run = (cents: number[], count = 1) =>
    runRemote(
      { groups: Array.from({ length: count }, () => ({ name: 'Private', cents })) },
      token,
      () => {},
      new AbortController().signal,
    );
  await assert.rejects(run([1], 21), /20 expense categories/);
  await assert.rejects(run([0.1]), /integer cents/);
  await assert.rejects(run([Number.MAX_SAFE_INTEGER, 1]), /integer cents/);
  await assert.rejects(run(Array(10001).fill(1)), /10,000/);
  await assert.rejects(run(Array(10000).fill(12345678)), /128 KiB/);
  assert.deepEqual(requests, ['GET /queues']);
});

test('a worker result that disagrees with the exact cent sum cannot complete a report', async (t) => {
  mockProject(t, (endpoint) => {
    if (endpoint === '/jobs/' + jobs[2]!.id) return response({ ...jobs[2], result: { sum: 514 } });
  });
  await assert.rejects(
    runRemote(input, token, () => {}, new AbortController().signal),
    /verify a worker result/,
  );
});

test('ambiguous workflow creation errors are never retried', async (t) => {
  const requests = mockProject(t, (endpoint) => {
    if (endpoint === '/workflows') throw new TypeError('connection lost');
    return undefined;
  });
  await assert.rejects(
    runRemote(input, token, () => {}, new AbortController().signal),
    /Check Workflows/,
  );
  assert.deepEqual(requests, ['GET /queues', 'POST /workflows']);
});

test('a lost run response preserves the workflow ID and never starts a second execution', async (t) => {
  const requests = mockProject(t, (endpoint) => {
    if (endpoint === path + '/run') throw new TypeError('connection lost');
    return undefined;
  });
  let submitted: string | undefined;
  await assert.rejects(
    runRemote(
      input,
      token,
      (progress) => {
        submitted = progress.workflowId;
      },
      new AbortController().signal,
    ),
    /Open Workflows/,
  );
  assert.equal(submitted, workflow);
  assert.deepEqual(requests, ['GET /queues', 'POST /workflows', 'POST ' + path + '/run']);
});

test('an exhausted category and its cancelled dependent show real terminal states', async (t) => {
  const requests = mockProject(t, (endpoint) => {
    if (endpoint === path)
      return response({
        id: workflow,
        status: 'FAILED',
        nodes: jobs.map((job, i) => ({
          ...job,
          status: ['DEAD_LETTERED', 'COMPLETED', 'CANCELLED'][i],
        })),
      });
  });
  const updates: ReportProgress[] = [];
  await assert.rejects(
    runRemote(input, token, (progress) => updates.push(progress), new AbortController().signal),
    /workflow failed/,
  );
  assert.deepEqual(
    updates.at(-1)?.jobs.map(({ status }) => status),
    ['DEAD_LETTERED', 'COMPLETED', 'CANCELLED'],
  );
  assert.deepEqual(
    requests.filter((entry) => entry.startsWith('GET /jobs')),
    ['GET /jobs/' + jobs[1]!.id],
  );
});

test('aborting during creation cancels the returned draft without starting its jobs', async (t) => {
  const controller = new AbortController();
  const requests = mockProject(t, (endpoint) => {
    if (endpoint === '/workflows') controller.abort();
    if (endpoint === path + '/cancel') return response({ id: workflow });
  });
  await assert.rejects(
    runRemote(input, token, () => {}, controller.signal),
    { name: 'AbortError' },
  );
  assert.deepEqual(requests, ['GET /queues', 'POST /workflows', 'POST ' + path + '/cancel']);
});

test('cancellation interrupts the poll delay even when the cancellation endpoint fails', async (t) => {
  const controller = new AbortController();
  const requests = mockProject(t, (endpoint) => {
    if (endpoint === path)
      return response({
        id: workflow,
        status: 'RUNNING',
        nodes: jobs.map((job) => ({ ...job, status: 'READY' })),
      });
    if (endpoint === path + '/cancel') throw new TypeError('connection lost');
  });
  await assert.rejects(
    runRemote(
      input,
      token,
      ({ jobs }) => {
        if (jobs[0]?.status === 'READY') setTimeout(() => controller.abort(), 1);
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  );
  assert.equal(requests.at(-1), 'POST ' + path + '/cancel');
  assert.equal(requests.filter((entry) => entry === 'GET ' + path).length, 1);
});
