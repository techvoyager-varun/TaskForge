<h1 align="center">
  <img src="apps/web/public/flame.svg" width="34" height="34" alt=""> TaskForge
</h1>

<p align="center">
  <strong>Distributed job queue and workflow engine built with C++20, PostgreSQL and TypeScript</strong>
</p>

<p align="center">
  <a href="https://github.com/techvoyager-varun/TaskForge/actions/workflows/build.yml"><img src="https://github.com/techvoyager-varun/TaskForge/actions/workflows/build.yml/badge.svg?branch=main" alt="Build and verify on main"></a>
</p>

<p align="center">
  <a href="https://techvoyager-varun.github.io/TaskForge/"><strong>Try the browser demo</strong></a> ·
  <a href="#run-locally">Run the cluster</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="docs/api/README.md">API reference</a> ·
  <a href="#benchmarks">Benchmarks</a>
</p>

Submit background jobs over HTTP, run independent tasks in parallel and track every attempt in a React dashboard. If a worker disappears, TaskForge can reassign the job and reject a late result from the original worker.

## Try a real workflow

The [expense report](https://techvoyager-varun.github.io/TaskForge/) turns **17 transactions into six jobs**. Five jobs calculate category totals. The sixth waits for all five to succeed, then adds the original amounts. The report checks each result against the input before enabling CSV export.

<p align="center">
  <a href="docs/screenshots/expense-report.png"><img src="docs/screenshots/expense-report.png" width="380" alt="Expense report showing $1,964.90 and the C++ worker assigned to each category"></a>
  <a href="apps/web/public/workflow.png"><img src="apps/web/public/workflow.png" width="380" alt="Workflow inspector showing five category jobs converging on the final total"></a>
</p>

<p align="center"><em>The expense report and its six-job workflow from the same local run. Select an image to enlarge it.</em></p>

- **Browser demo** — Open the sample or import a CSV with `Category` and `Amount` columns. Web Workers calculate on your device. Your file stays in the browser. Export the report before leaving.
- **Local cluster** — Choose **Run on cluster** to use the C++ workers. The project stores the numeric amounts and anonymous job keys. File names and category labels stay in the browser.

<details>
<summary>CSV format and limits</summary>

```csv
Category,Amount
Groceries,42.50
Transport,12.00
Groceries,-2.50
```

Negative amounts represent refunds. This example totals **52.00**. Use one currency per file. The currency selector changes formatting only. The importer accepts up to 2,000 entries, 20 categories and 2 MiB per file. It ignores extra columns.

</details>

## Run locally

Install Git, Node.js 22.12 or later and Docker Compose v2 with Linux containers. Docker builds the C++ binaries and starts PostgreSQL, Redis and Kafka.

```sh
git clone https://github.com/techvoyager-varun/TaskForge.git
cd TaskForge
node scripts/setup-env.mjs
docker compose up --build --wait --scale worker=2 --scale scheduler=2
docker compose run --rm -T admin "Demo"
```

The last command creates a project and prints `project_id`, `queue_id` and a private `token`. Save the token securely. Run the admin command again only when you want another project.

1. Open the [local report](http://127.0.0.1:3000/). It starts in browser mode.
2. Choose **Run on cluster**, paste your token and select **Start workflow**.
3. Look for **C++ workers**, **6 / 6 jobs** and **$1,964.90**. Worker IDs depend on scheduling.
4. Open **Dashboard → Workflows → Expense report** in the same tab. Select `total` to verify the stored result of `196490` cents and inspect the attempt history.

**Test automatic recovery.** In the [dashboard](http://127.0.0.1:3000/#connect), choose **Submit job**, select `fail` and enter `{"fail_until_attempt": 1}` as the payload. Leave **Maximum attempts** at three. Open the job to see the first failure and the successful second attempt. Submit a new job with one attempt to see it in **Dead letters**.

<details>
<summary>Operations dashboard</summary>

![Dashboard showing completed jobs, running jobs, backlog, dead letters and queue capacity](docs/screenshots/dashboard.png)

**Overview** streams project activity through Server-Sent Events. **Workers** shows heartbeats and available capacity. **Metrics** shows completion latency, throughput, cache performance and event delivery.

</details>

<details>
<summary>Check services, change ports or stop the cluster</summary>

```sh
docker compose ps
docker compose logs --tail 50 api scheduler worker
docker compose stop
```

The API binds to `127.0.0.1`. If port 3000 is busy, set `HTTP_PORT=3001` in `.env` before starting Compose and adjust the URLs. [Readiness](http://127.0.0.1:3000/health/ready) checks PostgreSQL and a Redis write. The `migrate` and `kafka-init` containers exit after setup.

Stopping preserves the data volumes. Keep the generated `.env` credentials with the database volume. To restart, repeat the `docker compose up` command above.

</details>

## Architecture

```mermaid
flowchart TD
    UI["React / API client"] <-->|REST and SSE| API["Express API"]
    API <-->|Rate limits and cache| Redis[(Redis)]
    API <-->|Jobs and results| DB[(PostgreSQL)]
    S["C++ schedulers"] <-->|Assign and recover| DB
    W["C++ workers"] <-->|Accept, renew and finish| DB
    DB -->|Outbox| P[Publisher]
    P --> K[Kafka] --> C[Analytics consumer]
    C -->|Update analytics| DB

    classDef engine fill:#222939,stroke:#525e76,color:#fff
    classDef storage fill:#fff1e9,stroke:#e06c39,color:#812e10
    classDef events fill:#e7f7f4,stroke:#349887,color:#105d50
    class API,S,W engine
    class DB,Redis storage
    class P,K,C events
```

**PostgreSQL coordinates execution.** The API commits each job before acknowledging it. [Schedulers](services/scheduler/main.cpp) and [workers](services/worker/main.cpp) call [database procedures](database/migrations) directly. Redis shares request limits across API replicas and caches job details by project, job and state version.

**Kafka carries lifecycle events.** Each job transition writes an event in the same transaction. A publisher delivers it to Kafka. The analytics consumer deduplicates event IDs and ignores older versions when updating its view. If Kafka goes offline, events accumulate in the outbox while workers continue processing jobs.

### How a job survives a worker crash

1. **Assign.** A scheduler checks queue and worker capacity, selects a ready job with `FOR UPDATE SKIP LOCKED` and grants a numbered attempt with a lease of up to six seconds.
2. **Execute.** One worker thread accepts the assignment. The handler renews its lease at checkpoints, up to the attempt deadline.
3. **Recover.** If the worker disappears, the scheduler detects the expired lease. It retries after a randomized backoff or moves the job to dead letters when attempts run out.
4. **Reject late results.** PostgreSQL [checks the worker, attempt number and lease](database/migrations/006_lease_fencing.sql) after taking the job lock. A delayed completion from the original worker cannot overwrite the current result.

> **Execution is at least once.** A worker can crash after an external action succeeds and before it records completion. Handlers that write to other systems need their own duplicate protection, such as a stable business key.

## Submit work

The [HTTP API](docs/api/README.md) accepts five [built-in handlers](services/core/include/taskforge/handlers.hpp) — `noop`, `echo`, `sum`, `sleep` and `fail`. Jobs accept a priority, a scheduled start time, a timeout and an attempt limit. The default queue runs up to four jobs concurrently.

<details>
<summary>Submit a sum job and wait for the result in PowerShell</summary>

Use the credentials from the admin command. The example submits one job, polls for up to 30 seconds and prints `60` on success.

```powershell
$base = 'http://127.0.0.1:3000/api/v1'
$queue = Read-Host 'Queue ID'
$token = [System.Net.NetworkCredential]::new('', (Read-Host 'Project token' -AsSecureString)).Password
$headers = @{ Authorization = "Bearer $token" }
$submit = $headers.Clone()
$submit['Idempotency-Key'] = [guid]::NewGuid().ToString()
$body = @{
    queue_id = $queue
    type = 'sum'
    payload = @{ numbers = @(10, 20, 30) }
} | ConvertTo-Json -Depth 5

$job = Invoke-RestMethod "$base/jobs" -Method Post -Headers $submit -ContentType 'application/json' -Body $body
$uri = "$base/jobs/$($job.data.id)"
$deadline = (Get-Date).AddSeconds(30)
do {
    Start-Sleep -Milliseconds 500
    $job = Invoke-RestMethod $uri -Headers $headers
} until ($job.data.status -in 'COMPLETED', 'CANCELLED', 'DEAD_LETTERED' -or (Get-Date) -ge $deadline)

if ($job.data.status -ne 'COMPLETED') { throw "Job $uri is $($job.data.status)" }
$job.data.result.sum
```

If the submission response is lost, repeat the POST with the same `$submit` and `$body`. Reusing the same `Idempotency-Key` with a different validated request returns HTTP 409. The key is scoped to the project and remains valid while the job is retained.

</details>

### Workflows

Create a draft with `POST /api/v1/workflows` and start it with `POST /api/v1/workflows/:id/run`. The dashboard includes a four-job example. The API validates the directed acyclic graph (DAG) before saving it.

- A job becomes eligible once all parents complete. Edges control execution order. Each job receives its own input payload.
- Cancelling a parent or exhausting its attempts cancels its descendants. Independent branches can finish.
- Retrying a workflow creates a linked draft and preserves the original run.

## Benchmarks

The [December 2026 benchmark](benchmarks/results/2026-12-27T18-57-47.507Z-audit.json) ran four batches of 80 synthetic 10 ms sleep jobs on an i7-13700H laptop under Docker. Each worker had four threads. The queue allowed eight concurrent jobs.

| Workers | Schedulers | Observed completions/s | P95 submission to completion |
| ------: | ---------: | ---------------------: | ---------------------------: |
|       1 |          1 |                  20.23 |                  2,395.84 ms |
|       2 |          1 |                  30.11 |                  1,729.40 ms |
|       1 |          2 |                  24.88 |                  2,298.94 ms |
|       2 |          2 |                  29.33 |                  1,601.81 ms |

All 320 jobs completed on their first attempt. In a separate crash test, a two-second job finished **15.41 seconds** after its worker was killed, across three attempts. Worker eligibility and retry delays can extend recovery beyond one lease.

These short runs include client polling time in throughput. Treat them as local observations. [Reproduce the workload and review its limitations](benchmarks/README.md).

## Development and validation

```sh
npm ci
npm test
npm run typecheck
npm run build
npm run build:pages
```

[GitHub Actions](https://github.com/techvoyager-varun/TaskForge/actions/workflows/build.yml) runs C++ concurrency checks, unit tests, service integration tests and Playwright browser tests before publishing the static demo. The [testing guide](docs/TESTING.md) covers worker crashes, competing schedulers, Redis failures, Kafka replay and desktop and mobile workflows.

<details>
<summary>Run the isolated integration suite</summary>

```sh
docker compose -f compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
docker compose -f compose.test.yml down -v
```

This stack uses disposable test data. The second command removes its volumes.

</details>

<details>
<summary>Build and test C++ on Linux</summary>

Install CMake 3.20+, GCC 12+, libpq, nlohmann-json and GTest.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build -j2
ctest --test-dir build --output-on-failure
```

For sanitizer builds, add `-DTASKFORGE_SANITIZER=address` or `-DTASKFORGE_SANITIZER=thread` to the configure command.

</details>

## Documentation

| Topic            | Resources                                                                                                                                                                               |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution        | [Job lifecycle and leases](docs/architecture/execution-model.md) · [Why PostgreSQL](docs/design-decisions/001-postgres-coordination.md) · [Failure model](docs/failure-model/README.md) |
| Integration      | [HTTP API](docs/api/README.md) · [OpenAPI schema](docs/api/openapi.json) · [Redis](docs/REDIS.md) · [Kafka and replay](docs/KAFKA.md)                                                   |
| Operations       | [Service management](docs/OPERATIONS.md) · [Testing](docs/TESTING.md) · [Benchmark methodology](benchmarks/README.md)                                                                   |
| Code walkthrough | [Learning guide](docs/LEARNING_GUIDE.md) · [Engineering report](docs/ENGINEERING_REPORT.md) · [Demo walkthrough](docs/INTERVIEW_GUIDE.md)                                               |

**Deployment scope.** The Compose stack runs on one host with one PostgreSQL instance and one Kafka broker. Access uses project tokens. Service networking assumes trusted hosts, handlers cooperate with cancellation and operators manage history retention manually.
