# Learn, debug and modify TaskForge

## 1. Run the actual system

Follow the [Compose setup](../README.md) and create a project with the admin CLI. Keep its token private. Open the dashboard and submit a sum with numbers `[2, 3, 7]`. The result should be 12. Inspect the job, attempts and logs. After restarting a worker, check that the job record remains in PostgreSQL.

Start with `packages/contracts/src/index.ts`. A handler name selects one predefined payload shape. Unknown fields, cycles, excessive graphs and arbitrary command names are rejected. Add input validation before expanding a handler contract.

## 2. Follow one HTTP transaction

Read `apps/api/src/app.ts`, `jobs.ts` and `database.ts`. Authentication hashes a project token and looks up the project. SQL queries scope resources to that project. Submission takes a project advisory lock, checks quota and queue ownership, inserts a job and audit record, then commits. An idempotency key plus canonical request hash allows a client to retry an uncertain HTTP response without creating another job.

Try the same key twice with the same body, then a changed body. Expect the same job, then HTTP 409. An empty key returns HTTP 400. The key stays valid while the job record is retained.

## 3. Understand the tables

Read migration 001 for projects, queues, workers, jobs and attempts. A job describes current durable state. Attempts preserve separate execution grants. `FAILED` and `TIMED_OUT` are attempt outcomes, while the job may enter `RETRY_WAIT` or `DEAD_LETTERED`. Constraints and triggers reject illegal transitions even when a C++ process calls the database directly.

The migration ledger stores checksums, so add a numbered migration for each schema change. [Migration 003](../database/migrations/003_acceptance_and_retry_quota.sql) applies the project quota to manual retries. [Migration 006](../database/migrations/006_lease_fencing.sql) contains the current acceptance, renewal and completion procedures.

## 4. Trace a C++ assignment

`services/scheduler/main.cpp` repeatedly invokes PostgreSQL dispatch and maintenance. The database locks eligible worker and queue rows, rechecks capacity and assigns a `READY` job. At dispatch the job is `RUNNING`, but the attempt is still `ASSIGNED`. After locking the job, `next_assignment` checks expiry and changes that exact attempt to `RUNNING`. Only the lane that changes the attempt gets the payload.

Each worker lane has its own `Database` object. `thread_pool.hpp` bounds pending work and owns the `std::jthread` instances. `runtime.hpp` handles process signals with a lock-free shutdown flag. `handlers.hpp` defines `Assignment`, the execution context and the handler registry. In `database.hpp`, asynchronous libpq calls and `poll` bound socket waits. The client drains results before reusing a connection.

## 5. Reason about failure

Use the [isolated worker crash test](../tests/integration/core.test.ts) to observe a worker killed during a sleep attempt. Lease expiry and backoff permit a later attempt. Recently dead workers can still receive work until their heartbeat ages out, so recovery can involve more than one wasted assignment.

Read the [two-session regression](../tests/cases/acceptance-gate.mjs). One session holds the job lock while the other tries to renew a valid lease. When the lock is released after expiry, `lock_active_attempt` rejects the renewal. Both renewal and completion require an accepted attempt with the current worker ID and attempt number.

A server-side statement timeout does not bound a silent network peer. The public TCP blackhole test accepts/forwards the initial database connection, then drops traffic while keeping sockets open. The C++ client must throw its own deadline instead of hanging. DNS resolution still lies outside this socket deadline.

Cancellation is cooperative. A renewal returns `CANCEL_REQUESTED` without extending the lease. If the cancellation request commits before the worker reports success, PostgreSQL records a cancelled attempt. If you add a handler with an external effect, use a stable job ID for business idempotency. Never add arbitrary shell execution to the public payload contract.

## 6. Follow a workflow

`workflows.ts` validates a DAG and writes draft nodes and edges. Starting it makes roots eligible. Maintenance releases a child only after all parents have completed. Children wait during parent retries. A dead-lettered or cancelled parent cancels its descendants. Workflow cancellation uses the maintenance advisory lock. Retry creates a new draft and preserves root lineage.

The [diamond test](../tests/cases/workflows.ts) compares each parent's finish time with its child's assignment time. The two middle nodes can run concurrently if worker and queue capacity allow it. The test verifies ordering without requiring them to overlap.

## 7. Learn the Redis boundary

`redis.ts` owns one reconnecting client, atomic Lua admission and cache counters. The client disables offline buffering and limits outstanding commands. When Redis is configured, `/health/ready` checks PostgreSQL and writes a Redis key with a 15-second expiry. This detects write failures even when Redis still responds to `PING`. Admission and readiness return HTTP 503 during a Redis outage. `/health/live` stays independent, and workers continue processing committed jobs.

Migration 004 advances a job version for job and attempt changes. Job detail first validates project ownership and the current version in PostgreSQL, then looks up that version's cache key. A miss reads the job and attempts in one SQL snapshot and caches it. A stale writer populates an old version, which is no longer current. Active entries expire after 5 seconds and terminal entries after 60 seconds. A cache hit still requires the PostgreSQL version check.

In `tests/integration/redis.test.ts`, inspect the two API replicas, exact concurrent quota, wrong-project entry, real TCP outage/reconnect and noeviction/OOM check. Do not replace these with mocks when changing Redis failure behavior.

## 8. Learn the outbox boundary

Migration 005 captures lifecycle changes in the same transaction as job/workflow updates. Compact events exclude payload/result/token material. `publisher.ts` claims rows and sends them to Kafka. Inspect the ack-loss injection in the Kafka integration test: Kafka accepts real records, then the simulated publisher failure prevents delivered_at from being written. A later publisher repeats the records.

`pipeline.ts` inserts an inbox event UUID and derived effects in one SQL transaction. Only a newer state_version replaces a projection. Handler success precedes Kafka offset acknowledgement. Invalid schemas get a persistent marker; SQL transaction failures roll back and retry. The consumer never writes jobs.

Replay uses another group and namespace. KAFKA.md explains the difference between Kafka retention replay and a repeatable-read snapshot of retained PostgreSQL events. Rebuild analytics without resetting live processing.

## 9. Read measurements accurately

The dashboard uses live API data. `Infrastructure.tsx` shows Redis client connectivity and hit counts, project outbox size, shared Kafka lag, dispatches, queue wait and attempt execution p95. Use `/health/ready` to check Redis write access. Missing lag means the measurement is unavailable. Check the consumer heartbeat alongside broker connectivity.

Cache counters are per API process. Outbox/analytics counts are project scoped. Broker lag and pipeline heartbeat/error status are deployment operational data. The analytics projection can retain historical terminal jobs after source-job retention, so it is not a second current-state authority.

## 10. Run and extend verification

```sh
npm ci
npm test
npm run typecheck
npm run build
docker compose -f compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
```

The Docker suite builds C++ and GoogleTest, starts isolated PostgreSQL, Redis and Kafka services, applies migrations and runs process, API and failure tests. It requires a test-named database and truncates test fixtures. Never point it at a real project database. CI runs the same suite. The [testing guide](TESTING.md) explains sanitizers and unsupported runtime reporting.

For a change, identify the invariant first, add a regression that can fail for the relevant behavior, then modify the smallest relevant boundary. A scheduler change should preserve fencing/capacity tests; an event change should preserve rollback, deduplication and replay; an API change should preserve tenant and input checks. Do not remove assertions just because timing becomes inconvenient.

## 11. Measure before optimizing

`benchmarks/audit.ts` runs in the isolated test stack with real C++ processes and HTTP submissions. It compares worker/scheduler counts, records percentiles/contention samples, times hits/forced misses and event publishing, and kills a worker. Raw JSON contains machine details and limitations. One short run is not proof of linear scaling. Queue/worker polling and transactional event writes add latency; optimize only after identifying a repeatable bottleneck.

## 12. Bound your production claims

Read FINAL_ENGINEERING_REPORT.md and RESUME_GUIDE.md. This implementation demonstrates useful invariants but still needs replicated infrastructure, authenticated encrypted Kafka networking, tested backups, coordinated event retention, larger performance studies and deployment security work. Explain what a successful test proves and what its environment does not cover.
