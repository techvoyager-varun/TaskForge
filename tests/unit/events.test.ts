import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eventSchema } from '../../apps/events/src/events.js';
import { validateConsumerTarget } from '../../apps/events/src/pipeline.js';

const id = randomUUID();
const project = randomUUID();
const timestamp = '2026-10-21T08:09:10.112233+00:00';
const job = {
  schema_version: 1,
  event_id: randomUUID(),
  event_type: 'JOB_READY',
  aggregate_type: 'job',
  aggregate_id: id,
  project_id: project,
  state_version: '1',
  occurred_at: timestamp,
  body: {
    id,
    project_id: project,
    status: 'READY',
    type: 'noop',
    queue_id: randomUUID(),
    workflow_id: null,
    attempt_no: 0,
    created_at: timestamp,
    finished_at: null,
  },
};

test('lifecycle versions accept only positive PostgreSQL bigint strings', () => {
  for (const state_version of ['1', '9223372036854775807'])
    assert.ok(eventSchema.safeParse({ ...job, state_version }).success);
  for (const state_version of [1, '0', '-1', 'invalid', '9223372036854775808', '9'.repeat(100)])
    assert.equal(eventSchema.safeParse({ ...job, state_version }).success, false);
});

test('lifecycle events match their aggregate, scope and status and contain only metadata', () => {
  const worker = {
    ...job,
    aggregate_type: 'worker',
    event_type: 'WORKER_OFFLINE',
    project_id: null,
    body: { id, heartbeat_at: timestamp },
  };
  const workflow = {
    ...job,
    aggregate_type: 'workflow',
    event_type: 'WORKFLOW_SNAPSHOT',
    body: { id, project_id: project, status: 'DRAFT', created_at: timestamp, finished_at: null },
  };
  for (const valid of [job, worker, workflow]) assert.deepEqual(eventSchema.parse(valid), valid);
  for (const invalid of [
    { ...worker, project_id: project },
    { ...worker, body: { ...worker.body, project_id: project } },
    { ...workflow, event_type: 'WORKFLOW_RUNNING' },
    { ...job, event_type: 'WORKFLOW_CREATED' },
    { ...job, event_type: 'JOB_COMPLETED' },
    { ...job, project_id: randomUUID() },
    { ...job, aggregate_id: randomUUID() },
    { ...job, body: { ...job.body, status: 'READY\0' } },
    { ...job, body: { ...job.body, payload: { message: 'private' } } },
  ])
    assert.equal(eventSchema.safeParse(invalid).success, false);
});

test('replay consumers cannot take live partitions or write to the live projection', () => {
  const group = 'taskforge-analytics-live-v1';
  const topic = 'taskforge.lifecycle.v1';
  const snapshot = 'taskforge.replay.snapshot';
  validateConsumerTarget('live', group, topic);
  validateConsumerTarget('rebuild', 'new-group', topic);
  validateConsumerTarget('rebuild', 'snapshot-group', snapshot);
  assert.throws(() => validateConsumerTarget('rebuild', group, topic), /live namespace/);
  assert.throws(() => validateConsumerTarget('live', 'new-group', topic), /live namespace/);
  assert.throws(() => validateConsumerTarget('live', group, snapshot), /replay topic/);
});
