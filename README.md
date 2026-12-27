# TaskForge

**A distributed job queue and workflow engine built with C++20, PostgreSQL, and TypeScript.** TaskForge implements scheduling, renewable leases, retry handling, and dependency coordination. An expense reporting app puts those mechanisms to work.

[**Try the expense report**](https://techvoyager-varun.github.io/TaskForge/) · [Run the cluster](#run-locally) · [API](docs/api/README.md) · [Test suite](docs/TESTING.md) · [CI results](https://github.com/techvoyager-varun/TaskForge/actions/workflows/build.yml)

![TaskForge expense report with category totals and worker assignments](docs/screenshots/expense-report.png)

## Try a real workflow

The public app starts with 17 sample transactions. Add an expense or import a CSV with `Category` and `Amount` columns. Expand a category to inspect its entries, then export the category totals. Refunds use negative numbers. The currency selector changes the display label only.

| Version                                                        | Where the work runs                                                          | What you can inspect                                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [GitHub Pages](https://techvoyager-varun.github.io/TaskForge/) | Up to two Web Workers in the browser                                         | Category results, worker assignments and a CSV download. No account or upload to a server.           |
| [Local stack](#run-locally)                                    | Choose **Run on cluster** to submit a workflow to PostgreSQL and C++ workers | Job attempts, logs, queue capacity, retry history, worker IDs and pipeline metrics in **Dashboard**. |

The sample creates five independent category jobs and one final job. Each uses the same `sum` contract with integer cents. The last job waits for all categories, then sums the original amounts. The app verifies the worker results against the input before enabling export. The expected total is **$1,964.90**.

The browser accepts one currency per report, up to 2,000 entries, 20 categories and a 2 MiB CSV. It discards extra columns. The cluster receives amounts and anonymous node keys. File names and category labels stay in the browser. Export before leaving the report. Submitted workflows and their numeric payloads remain in the project.

<details>
<summary>Inspect the completed workflow and the operations dashboard</summary>

![Six real sum jobs with the total waiting for all five categories](apps/web/public/workflow.png)

![Operations dashboard during a local batch run](docs/screenshots/dashboard.png)

</details>

## Architecture

```mermaid
flowchart LR
    U[Client / React dashboard] -->|Authenticated REST + SSE| A[Express API]
    A -->|Durable submission| P[(PostgreSQL)]
    S[C++ scheduler instances] -->|Transactional assignment / recovery| P
    W[C++ workers / bounded thread pools] -->|Accept / renew / fenced completion| P
    P -->|Assigned jobs| W
    A -->|Admission and versioned cache| R[(Redis)]
    P -->|Transactional outbox| B[Publisher]
    B --> K[Kafka]
    K --> C[Analytics consumer]
    C -->|Idempotent projection| P
```

PostgreSQL is the source of truth. The C++ scheduler grants leases using worker and queue row locks plus `FOR UPDATE SKIP LOCKED`. Workers renew leases and submit outcomes with an increasing attempt number. Stale or expired completions cannot overwrite the current attempt. Services communicate through constrained database procedures; workers do not expose HTTP execution endpoints.

**Execution is at least once.** A crash after an external side effect but before durable completion can cause that effect to repeat. Submission idempotency avoids duplicate job records; application handlers still need an idempotency strategy for their external effects.

## Run locally

Requires Git, Node.js 22.12+ (for the setup script or local development), and Docker Desktop with Linux containers running. A host C++ compiler and PostgreSQL installation are not needed for Compose.

```powershell
git clone https://github.com/techvoyager-varun/TaskForge.git
cd TaskForge
node scripts/setup-env.mjs
docker compose up -d --build --scale worker=2 --scale scheduler=2
docker compose run --rm admin "My project"
```

The last command prints a project ID, default queue ID, and a newly generated access token. Keep the token private. Open [the report](http://127.0.0.1:3000/), choose **Run on cluster**, enter that token and select **Start workflow**. Once the report completes, open [Dashboard](http://127.0.0.1:3000/#connect) → **Workflows** → **Expense report**. Select any node to inspect its result and attempt history.

You can also connect directly at [Dashboard](http://127.0.0.1:3000/#connect) and use **Submit job**. If port 3000 is occupied, set `HTTP_PORT=3001` in `.env` before starting Compose and use that port in the URLs above.

Only the API/dashboard port binds to the host, on loopback. PostgreSQL has a persistent named volume and no published host port. The migration container applies versioned schema changes and provisions separate least-privilege logins for the API, scheduler and workers. The dashboard token stays in browser session storage and is removed on disconnect.

```powershell
docker compose ps
docker compose logs -f scheduler worker
docker compose up -d --scale worker=4 --scale scheduler=2
docker compose stop
```

Stopping containers preserves data. Do not remove the database volume unless you intend to delete the project data. Generated `.env` secrets must match that volume on subsequent starts.

## Submit work

Use the IDs and token returned by project creation:

```powershell
$token = '<project access token>'
$queue = '<queue UUID>'
$headers = @{ Authorization = "Bearer $token"; 'Idempotency-Key' = 'example-sum-1' }
$body = @{ queue_id = $queue; type = 'sum'; payload = @{ numbers = @(10,20,30) } } | ConvertTo-Json -Depth 5
$job = Invoke-RestMethod http://127.0.0.1:3000/api/v1/jobs -Method Post -Headers $headers -ContentType 'application/json' -Body $body
Invoke-RestMethod "http://127.0.0.1:3000/api/v1/jobs/$($job.data.id)" -Headers $headers
```

A completed sum job returns `result: { "sum": 60 }`. The allowlisted handlers are `noop`, `echo`, `sum`, `sleep`, and `fail`. There is no arbitrary shell or user-code execution. Priority ranges from -100 to 100; higher values run first within a queue. `available_at` delays eligibility. `max_attempts` counts granted attempts, including assignments lost to a crash. `timeout_ms` bounds each assignment's execution deadline.

Reuse an `Idempotency-Key` only with the same validated request. Matching requests return the existing job; different requests using the same project-scoped key receive HTTP 409. Idempotency lasts as long as the job record is retained.

## Workflows

Create a draft through the dashboard or `POST /api/v1/workflows` with `name`, `queue_id`, a `nodes` array and an `edges` array. Nodes contain a unique `key`, handler `type`, and `payload`; edges contain `from` and `to` keys. The dashboard supplies a four-node diamond example.

Call `POST /api/v1/workflows/:id/run` to start it. Independent nodes run in parallel, subject to queue and worker capacity. A dependent becomes eligible only after all parents complete. An exhausted or cancelled parent cancels its downstream nodes. Workflow retries create a new draft execution with linked history, preserving the original run. This version orders tasks but does not automatically pass predecessor results into downstream payloads.

## Reliability and observability

- Six-second leases, renewed by cooperative handlers; ten-second worker availability window.
- Exponential retry delay with jitter, capped at five minutes; durable attempts and dead-letter records.
- Running cancellation is cooperative; expiry recovers abandoned work after crashes.
- Multiple scheduler instances safely compete for worker and queue capacity.
- Queue limits, a 10,000-active-job project quota, and round-robin queue selection.
- Project-scoped job, workflow, log and metric access using hashed 256-bit bearer tokens.
- Live SSE snapshots, searchable jobs, attempt history, worker heartbeats, DAG visualization and authenticated Prometheus-format metrics.

C++ is used for explicit lifetime management and concurrency control; Express/TypeScript keeps the client-facing API straightforward. PostgreSQL makes the coordination protocol transactional and inspectable. Redis supplies shared API admission and version-qualified job caching. A PostgreSQL transactional outbox feeds Kafka lifecycle events into an idempotent analytics projection. The C++ scheduler retains scheduling authority; gRPC and OpenTelemetry remain outside this implementation.

## Development and validation

```powershell
npm ci
npm test
npm run typecheck
npm run build
npm run build:pages
```

For C++ on Linux with CMake 3.20+, GCC 12+, libpq, nlohmann-json and GTest installed:

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build -j2
ctest --test-dir build --output-on-failure
```

Optional build instrumentation: `-DTASKFORGE_SANITIZER=address` or `thread`. `npm run dev:api` needs a `DATABASE_URL` for an API-role login; `npm run dev:web` proxies to the API on port 3000. Compose is the supported fresh-start route, including database setup. See [verification](docs/verification.md) for checks actually run and [benchmarks](benchmarks/README.md) for measured results.

CI tests C++ concurrency, PostgreSQL coordination, process crashes, Redis outages, Kafka replay and desktop and mobile browser flows. The [testing guide](docs/TESTING.md) describes how to reproduce the checks. GitHub Pages deploys only the static `dist/pages` build after verification.

## Documentation

- [Execution model](docs/architecture/execution-model.md) and [design decisions](docs/design-decisions/001-postgres-coordination.md)
- [API guide](docs/api/README.md) and [OpenAPI contract](docs/api/openapi.json)
- [Failure model](docs/failure-model/README.md)
- [Operations](docs/OPERATIONS.md)
- [Interview guide](docs/INTERVIEW_GUIDE.md) and [learning guide](docs/LEARNING_GUIDE.md)
- [Final engineering report](docs/FINAL_ENGINEERING_REPORT.md) and [resume guide](docs/RESUME_GUIDE.md)
- [Redis behavior](docs/REDIS.md) and [Kafka/outbox/replay](docs/KAFKA.md)

## Current boundaries

This is a local-development and portfolio implementation, not a certified production service. It uses project access tokens rather than individual accounts/RBAC, has no cross-region consensus, and relies on trusted service hosts and PostgreSQL availability. Built-in handlers cooperate with cancellation; arbitrary uninterruptible custom handlers are not supported. History retention is manual and bounded to standalone jobs; workflow history remains retained. Metrics aggregate database records and are intended for modest workloads; large installations need incremental aggregates and longer performance studies.

Run the isolated integration suite from a clean checkout:

```sh
docker compose -f compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
docker compose -f compose.test.yml down -v
```

The test stack is disposable and publishes no infrastructure ports. Production Compose keeps Redis and Kafka private; see the operations guide for credentials, restart behavior and limitations.
