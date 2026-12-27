import type { ReportInput, ReportProgress } from './model';

export async function runLocal(
  input: ReportInput,
  update: (value: ReportProgress) => void,
  signal: AbortSignal,
): Promise<ReportProgress> {
  const { groups } = input;
  const jobs: ReportProgress['jobs'] = [
    ...groups.map((_, i) => ({ key: 'category_' + i, status: 'READY' })),
    { key: 'total', status: 'PENDING' },
  ];
  const snapshot = () => ({ jobs: jobs.map((job) => ({ ...job })) });
  const pool: Worker[] = [];
  const shutdown = new AbortController();
  const active = AbortSignal.any([signal, shutdown.signal]);

  async function execute(slot: number, index: number, cents: number[]) {
    active.throwIfAborted();
    const worker = pool[slot]!;
    const job = jobs[index]!;
    job.status = 'RUNNING';
    job.worker = 'Browser ' + (slot + 1);
    job.attempts = 1;
    update(snapshot());
    active.throwIfAborted();
    job.cents = await new Promise<number>((resolve, reject) => {
      const cancel = () => reject(active.reason);
      active.addEventListener('abort', cancel, { once: true });
      worker.onmessage = ({ data }: MessageEvent<number>) => {
        active.removeEventListener('abort', cancel);
        resolve(data);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message || 'The browser worker could not run.'));
      };
      worker.onmessageerror = () => reject(new Error('Could not read the worker result.'));
      worker.postMessage(cents);
    });
    active.throwIfAborted();
    job.status = 'COMPLETED';
    update(snapshot());
  }

  try {
    active.throwIfAborted();
    update(snapshot());
    active.throwIfAborted();
    for (let i = 0; i < Math.min(2, Math.max(1, groups.length)); i++) {
      pool.push(new Worker(new URL('./sum.worker.ts', import.meta.url), { type: 'module' }));
    }
    let next = 0;
    await Promise.all(
      pool.map(async (_, slot) => {
        while (next < groups.length) {
          const index = next++;
          await execute(slot, index, groups[index]!.cents);
        }
      }),
    );
    active.throwIfAborted();
    jobs[groups.length]!.status = 'READY';
    update(snapshot());
    await execute(
      0,
      groups.length,
      groups.flatMap((group) => group.cents),
    );
    return snapshot();
  } finally {
    // A failed category also cancels any other in-flight calculation.
    shutdown.abort();
    for (const worker of pool) worker.terminate();
  }
}
