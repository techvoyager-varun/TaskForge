# Durable execution model

## Boundaries

The Express API authenticates project tokens, validates payloads, and writes job requests. A separate C++20 scheduler selects available workers and asks PostgreSQL to grant leases. C++ workers execute a fixed registry of handlers through a bounded thread pool and persist results with a fenced compare-and-update. The React dashboard reads real API data. Redis provides shared admission and version-qualified job caching. PostgreSQL lifecycle triggers append outbox events in the same transaction. Kafka publishers and consumers maintain rebuildable analytics.

The scheduler and workers use libpq to call PostgreSQL procedures directly. Separate database roles give the scheduler permission to dispatch and workers permission to accept, renew and finish assignments. Compose keeps PostgreSQL on its internal network.

## Data model

Projects have hashed API tokens and contain queues. Jobs have a queue, type, validated JSON payload, priority, availability time, maximum attempts, timeout, current attempt number, owner and lease deadline. Attempts preserve every assignment and outcome. Workflow nodes are jobs; edges reference jobs in the same workflow. Logs and dead-letter records are durable. Project-scoped idempotency keys compare request contents and reject reuse for a different request.

## State machine

- A standalone job starts in `READY` or, for delayed execution, `PENDING`. Workflow nodes start in `PENDING`. The successful path is `READY → RUNNING → COMPLETED`.
- A failed or timed-out attempt moves the job to `RETRY_WAIT`, then back to `READY` after backoff. An exhausted job becomes `DEAD_LETTERED`.
- A running job follows `RUNNING → CANCEL_REQUESTED → CANCELLED`. Jobs in `PENDING`, `READY` or `RETRY_WAIT` can be cancelled directly.
- Manual retry gives a cancelled or dead-lettered standalone job three more attempts, subject to quota and the attempt limit. The attempt counter never resets. Workflow retry creates a new draft linked to the original execution.

## Lease protocol

Each scheduler offers one job per eligible worker per round. A worker gets another turn in the same poll only after a successful assignment with capacity left. An empty queue therefore costs one dispatch attempt per worker. Competing schedulers can interleave their rounds, so exact balance is not guaranteed across the cluster.

1. **Dispatch.** The scheduler locks a live worker, checks its capacity, locks an eligible queue and rechecks the queue limit. It selects a ready job with `FOR UPDATE SKIP LOCKED`. In one transaction, it increments the attempt number, sets the job to `RUNNING` and inserts an `ASSIGNED` attempt. A lease lasts up to six seconds and cannot extend beyond the execution deadline.
2. **Acceptance.** After locking the job, `next_assignment` rechecks the deadline and lease. It returns work only if it changes the current attempt from `ASSIGNED` to `RUNNING`. This prevents two lanes reading the same snapshot from both starting the handler.
3. **Renewal and completion.** [Migration 006](../../database/migrations/006_lease_fencing.sql) requires an accepted attempt with the current worker ID and attempt number. The procedures check expiry **after** taking the job lock. A renewal that waits past expiry cannot revive the lease. If cancellation commits first, the worker can no longer extend the lease or record success.
4. **Recovery.** Maintenance settles expired assignments, applying retry or dead-letter rules unless cancellation was requested. A late completion is rejected even before a replacement exists. A crash after an external effect can still repeat that effect on retry. Handlers need a stable idempotency key for external writes.

Workflow cancellation takes the maintenance advisory lock before workflow and job row locks. Manual retries take the same project quota lock as submissions.

## Workflows

Submission validates references and rejects duplicate edges, self-dependencies and cycles using Kahn's algorithm in O(V + E) time and space. Workflow creation is one transaction. A workflow starts explicitly and roots become eligible first. Maintenance promotes a dependent only when every predecessor is `COMPLETED`. Descendants wait during retries and are cancelled when a predecessor becomes `DEAD_LETTERED` or `CANCELLED`. Independent nodes can execute concurrently.

## Failures and security

The API acknowledges a new job only after commit. PostgreSQL preserves requests, leases and workflow state across process restarts. A crashed worker can receive further assignments until its last heartbeat is ten seconds old. Retry backoff also extends recovery.

With Redis configured, `/health/ready` requires both a PostgreSQL query and a successful short-lived Redis write. A Redis outage returns HTTP 503 at admission while previously committed work continues. Kafka outages leave events in the outbox. The built-in handlers cooperate with cancellation and timeouts. Credentials come from environment variables, API tokens are hashed and queries use bound parameters.

## Alternatives

A Node-only queue would simplify deployment but would bypass the C++ scheduling requirement. gRPC between every service would add transport complexity before it improves this vertical slice. Direct PostgreSQL coordination is chosen for auditable transactional correctness; separate executables preserve the scheduler/worker boundaries.

## Verification

The [integration suite](../TESTING.md) exercises PostgreSQL and C++ processes with competing schedulers, worker crashes, cancellation and retries. The [two-session regression](../../tests/cases/acceptance-gate.mjs) pauses assignment or renewal across a lock boundary to test stale snapshots and lease expiry.

## Cache and event consistency

See [Redis](../REDIS.md) and [Kafka](../KAFKA.md). Every cache lookup first checks the project-owned job version in PostgreSQL. Events may duplicate or reorder. The analytics inbox and monotonic projection commit with durable consumed offsets before Kafka acknowledgement. Replay uses a separate namespace.
