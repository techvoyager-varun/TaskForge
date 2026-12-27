import { api, ApiError, get } from '../api';
import type { Job, Queue, Workflow, WorkflowNode } from '../types';
import type { ReportInput, ReportProgress } from './model';

type Result = ReportProgress['jobs'][number];
type SumJob = Pick<Job, 'id' | 'type' | 'workflow_id' | 'status' | 'attempt_no'> & {
  node_key: string;
  worker_id: string;
  result: { sum: number } | null;
};

function checkedSum(numbers: number[]) {
  let total = 0;
  for (const amount of numbers) {
    total += amount;
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(total))
      throw new Error('Expense amounts and totals must be safe integer cents.');
  }
  return total;
}

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 1500);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function runRemote(
  input: ReportInput,
  token: string,
  update: (value: ReportProgress) => void,
  signal: AbortSignal,
): Promise<ReportProgress> {
  signal.throwIfAborted();
  if (!input.groups.length || input.groups.length > 20)
    throw new Error('Choose between 1 and 20 expense categories.');
  const categories = input.groups.map(({ cents }, index) => ({
    key: 'category_' + index,
    type: 'sum',
    payload: { numbers: [...cents] },
  }));
  // Dependencies control execution order. TaskForge does not forward parent results.
  const numbers = categories.flatMap((node) => node.payload.numbers);
  if (!numbers.length || numbers.length > 10000)
    throw new Error('Each report must contain between 1 and 10,000 amounts.');
  const nodes = [...categories, { key: 'total', type: 'sum', payload: { numbers } }];
  const expected = new Map(nodes.map(({ key, payload }) => [key, checkedSum(payload.numbers)]));
  const queues = await get<{ data: Queue[] }>(token, '/queues', signal);
  const queue = queues.data[0];
  if (!queue) throw new Error('Create a project queue before running this report.');
  const request = {
    name: 'Expense report',
    queue_id: queue.id,
    nodes,
    edges: categories.map(({ key }) => ({ from: key, to: 'total' })),
  };
  if (new TextEncoder().encode(JSON.stringify(request)).length > 128 * 1024)
    throw new Error('The report exceeds 128 KiB. Choose fewer expenses.');

  // Creation has no idempotency key. Send it once and allow a bounded wait for
  // the ID even on cancellation, so we can cancel a draft that already committed.
  signal.throwIfAborted();
  const created = await api<{ data: Workflow }>(
    token,
    '/workflows',
    request,
    {},
    AbortSignal.timeout(15000),
  ).catch((error) => {
    signal.throwIfAborted();
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
    throw new Error(
      'Could not confirm submission. Check Workflows before creating another report.',
    );
  });
  const workflowId = created.data?.id;
  if (!workflowId) throw new Error('Missing report ID. Check Workflows before submitting again.');
  const path = '/workflows/' + workflowId;
  const results = new Map<string, Result>();
  let terminal = false;
  try {
    signal.throwIfAborted();
    update({ workflowId, jobs: nodes.map(({ key }) => ({ key, status: 'PENDING' })) });
    signal.throwIfAborted();
    await api(token, path + '/run', {}, {}, signal);
    while (true) {
      const { data } = await get<{ data: Workflow }>(token, path, signal);
      signal.throwIfAborted();
      if (data.id !== workflowId || data.nodes?.length !== nodes.length)
        throw new Error('The workflow does not match this report.');
      const byKey = new Map(data.nodes.map((node) => [node.node_key, node]));
      const ordered = nodes.map(({ key }) => {
        const node = byKey.get(key);
        if (node?.type !== 'sum') throw new Error('Missing expense calculation in workflow.');
        return node;
      });
      terminal =
        data.status === 'COMPLETED' || data.status === 'FAILED' || data.status === 'CANCELLED';
      // Read each completed job once, even when other categories take several polls.
      const ready = ordered.filter((node) => node.status === 'COMPLETED' && !results.has(node.id));
      for (let i = 0; i < ready.length; i += 4) {
        await Promise.all(
          ready.slice(i, i + 4).map(async (node) => {
            const { data: job } = await get<{ data: SumJob }>(token, '/jobs/' + node.id, signal);
            results.set(
              node.id,
              verifiedResult(job, node, workflowId, expected.get(node.node_key)!),
            );
          }),
        );
      }
      signal.throwIfAborted();
      const jobs = ordered.map((node) => {
        const result = results.get(node.id);
        if (result && (result.key !== node.node_key || node.status !== 'COMPLETED'))
          throw new Error('A completed calculation changed during the report.');
        return result ? { ...result } : { key: node.node_key, status: node.status };
      });
      const progress = { workflowId, jobs };
      update(progress);
      if (data.status === 'COMPLETED' && jobs.every((job) => job.status === 'COMPLETED'))
        return progress;
      if (data.status === 'FAILED')
        throw new Error('Report workflow failed. Check its job history.');
      if (data.status === 'CANCELLED') throw new Error('Report workflow was cancelled.');
      if (data.status !== 'RUNNING') throw new Error('Unexpected report workflow state.');
      await waitForPoll(signal);
    }
  } catch (error) {
    if (signal.aborted && !terminal)
      await api(token, path + '/cancel', {}, {}, AbortSignal.timeout(5000)).catch(() => {});
    signal.throwIfAborted();
    if (error instanceof TypeError || (error instanceof ApiError && error.status >= 500))
      throw new Error('Lost connection to the report. Open Workflows to check its status.');
    throw error;
  }
}

function verifiedResult(
  job: SumJob,
  node: WorkflowNode,
  workflowId: string,
  expected: number,
): Result {
  if (
    job.id !== node.id ||
    job.workflow_id !== workflowId ||
    job.node_key !== node.node_key ||
    job.type !== 'sum' ||
    job.status !== 'COMPLETED' ||
    job.result?.sum !== expected ||
    typeof job.worker_id !== 'string' ||
    !job.worker_id ||
    !Number.isSafeInteger(job.attempt_no) ||
    job.attempt_no < 1
  )
    throw new Error(
      'Could not verify a worker result. Check the workflow before using this report.',
    );
  return {
    key: node.node_key,
    status: job.status,
    cents: job.result.sum,
    worker: job.worker_id,
    attempts: job.attempt_no,
  };
}
