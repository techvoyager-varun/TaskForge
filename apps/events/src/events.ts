import { z } from 'zod';
import { jobStatuses, jobTypes, type JobStatus } from '../../../packages/contracts/src/index.js';

// Migration 005 publishes only this metadata. Validate it before attempting a SQL projection.
const timestamp = z.iso.datetime({ offset: true });
const common = {
  event_id: z.uuid(),
  schema_version: z.literal(1),
  aggregate_id: z.uuid(),
  state_version: z
    .string()
    .regex(/^[1-9][0-9]{0,18}$/)
    .pipe(
      z
        .string()
        .refine(
          (value) => BigInt(value) <= 9223372036854775807n,
          'Version exceeds PostgreSQL bigint',
        ),
    ),
  occurred_at: timestamp,
};
const projectBody = {
  id: z.uuid(),
  project_id: z.uuid(),
  created_at: timestamp,
  finished_at: timestamp.nullable(),
};
const workflowStatuses = ['DRAFT', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
const jobEvents = {
  JOB_CREATED: jobStatuses,
  JOB_SNAPSHOT: jobStatuses,
  JOB_READY: ['READY'],
  JOB_ASSIGNED: ['RUNNING'],
  JOB_STARTED: ['RUNNING'],
  JOB_COMPLETED: ['COMPLETED'],
  JOB_FAILED: ['RETRY_WAIT', 'DEAD_LETTERED'],
  JOB_RETRIED: ['READY'],
  JOB_CANCEL_REQUESTED: ['CANCEL_REQUESTED'],
  JOB_CANCELLED: ['CANCELLED'],
} satisfies Record<string, readonly JobStatus[]>;
const workflowEvents = {
  WORKFLOW_CREATED: workflowStatuses,
  WORKFLOW_SNAPSHOT: workflowStatuses,
  WORKFLOW_RUNNING: ['RUNNING'],
  WORKFLOW_COMPLETED: ['COMPLETED'],
  WORKFLOW_FAILED: ['FAILED'],
  WORKFLOW_CANCELLED: ['CANCELLED'],
} satisfies Record<string, readonly (typeof workflowStatuses)[number][]>;

export const eventSchema = z
  .discriminatedUnion('aggregate_type', [
    z.strictObject({
      ...common,
      aggregate_type: z.literal('job'),
      event_type: z.enum(Object.keys(jobEvents) as (keyof typeof jobEvents)[]),
      project_id: z.uuid(),
      body: z.strictObject({
        ...projectBody,
        queue_id: z.uuid(),
        workflow_id: z.uuid().nullable(),
        type: z.enum(jobTypes),
        attempt_no: z.int().nonnegative(),
        status: z.enum(jobStatuses),
      }),
    }),
    z.strictObject({
      ...common,
      aggregate_type: z.literal('workflow'),
      event_type: z.enum(Object.keys(workflowEvents) as (keyof typeof workflowEvents)[]),
      project_id: z.uuid(),
      body: z.strictObject({ ...projectBody, status: z.enum(workflowStatuses) }),
    }),
    z.strictObject({
      ...common,
      aggregate_type: z.literal('worker'),
      event_type: z.literal('WORKER_OFFLINE'),
      project_id: z.null(),
      body: z.strictObject({ id: z.uuid(), heartbeat_at: timestamp }),
    }),
  ])
  .superRefine((event, ctx) => {
    if (event.body.id !== event.aggregate_id)
      ctx.addIssue({ code: 'custom', message: 'aggregate ID mismatch' });
    if (event.aggregate_type === 'worker') return;
    if (event.project_id !== event.body.project_id)
      ctx.addIssue({ code: 'custom', message: 'project ID mismatch' });
    const statuses: readonly string[] =
      event.aggregate_type === 'job'
        ? jobEvents[event.event_type]
        : workflowEvents[event.event_type];
    if (!statuses.includes(event.body.status))
      ctx.addIssue({ code: 'custom', message: 'event type/status mismatch' });
  });
export type LifecycleEvent = z.infer<typeof eventSchema>;
export function envelope(row: Record<string, any>): LifecycleEvent {
  return eventSchema.parse({
    event_id: row.event_id,
    schema_version: row.schema_version,
    event_type: row.event_type,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    project_id: row.project_id,
    state_version: String(row.state_version),
    occurred_at: new Date(row.occurred_at).toISOString(),
    body: row.body,
  });
}
