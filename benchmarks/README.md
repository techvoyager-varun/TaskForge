# Reproducible workload measurements

Use a dedicated empty queue. Create it through POST /api/v1/queues with concurrency_limit 8. Set TASKFORGE_TOKEN and TASKFORGE_QUEUE in your shell environment; never put them in tracked files.

```powershell
$env:TASKFORGE_URL = 'http://127.0.0.1:3000'
$env:TASKFORGE_TOKEN = '<your project token>'
$env:TASKFORGE_QUEUE = '<dedicated queue UUID>'
$env:BENCH_COUNT = '80'
$env:BENCH_CONCURRENCY = '8'
node benchmarks/run.mjs
```

Set BENCH_HANDLER to sum to compute the sum of 10,000 numbers in every job, or to sleep with BENCH_DURATION_MS=25 for timed synthetic work. The sum workload checks a returned result against 50,005,000. BENCH_OUTPUT optionally writes JSON to a local path. Count is deliberately capped at 100 so completion polling needs one API page. Do not run concurrent producers into the benchmark queue. The API's 300 requests/minute limit remains enabled; the report counts throttled requests and includes their waiting time.

## Observed on 21 October 2026

Host: Intel Core i7-13700H, 20 logical processors, 15.7 GiB RAM, Windows 10.0.26300, Docker Desktop Linux engine 29.8.0. Docker reported 20 CPUs and approximately 7.6 GiB allocated memory. Node client v22.17.0. PostgreSQL 17.11; C++ release build, GCC 12.2, libpq 15.19. Two scheduler processes; four execution lanes per worker; queue limit 8; eight HTTP producers; 80 jobs per sample. A separate development stack was also present on the host. These were short single samples without dedicated-machine isolation or a warm-up protocol.

| Workload              | Workers | Submission jobs/s | HTTP-observed completions/s | Completion p50 / p95 / p99 (ms) |
| --------------------- | ------: | ----------------: | --------------------------: | ------------------------------- |
| Synthetic no-op       |       1 |             74.03 |                       27.85 | 1412 / 1933 / 2023              |
| Synthetic no-op       |       2 |             95.52 |                       46.36 | 710 / 847 / 908                 |
| Synthetic 25 ms sleep |       2 |             82.45 |                       23.35 | 815 / 1083 / 1135               |
| Sum 10,000 numbers    |       2 |             30.76 |                       28.32 | 338 / 431 / 464                 |

All four samples completed 80/80 jobs with zero extra attempts and zero rate-limited requests. Exact observations and UTC start times are in results/. Latencies use durable created_at and finished_at timestamps rounded to milliseconds by the HTTP JSON representation. Completion throughput is count divided by client-observed wall time; it includes polling and HTTP delays and is not a server-only execution rate. Completion latency and this wall-time rate measure different intervals.

Measurements were recorded during implementation before the final coordination hardening; rerun the current checkout before comparing changes. These observations do not establish sustained capacity, a general scaling factor, a database saturation point, scheduler CPU cost under load, or production suitability. No-op and sleep work are synthetic overhead measurements. The sum sample does actual numeric work but is still a small microbenchmark. Repeated longer runs, error bars, CPU/memory sampling during load, and database query analysis remain future performance work.

## Redis/Kafka audit on 27 December 2026

The [fresh run](results/2026-12-27T18-57-47.507Z-audit.json) used the Docker test image on an i7-13700H laptop with Node.js 22.24.0. Each row represents a separate batch of 80 synthetic 10 ms sleep jobs, with eight HTTP clients, a queue limit of eight and four threads per worker. All 320 jobs completed on the first attempt. The client measured throughput through its last completion poll. Execution duration covers only the running attempt.

| Workers | Schedulers | Observed completions/s | Completion p95 ms | Mean execution ms |
| ------- | ---------- | ---------------------- | ----------------- | ----------------- |
| 1       | 1          | 20.23                  | 2395.84           | 15.69             |
| 2       | 1          | 30.11                  | 1729.40           | 16.88             |
| 1       | 2          | 24.88                  | 2298.94           | 15.59             |
| 2       | 2          | 29.33                  | 1601.81           | 16.56             |

The crash test used a separate two-second sleep job. It completed after three attempts, 15.41 seconds after the worker was killed. The publisher delivered 1,619 events and observed consumer lag reached zero. These short, sequential measurements describe one development machine. They cannot establish sustained capacity or a causal improvement over the older run.

## Reproduce the audit

Both benchmark scripts reject incomplete, negative or non-finite timing series before reporting a result. Each new audit writes a timestamped file.

```sh
docker compose -f compose.test.yml up -d db redis kafka
docker compose -f compose.test.yml build tests
docker compose -f compose.test.yml run --rm tests node --import tsx benchmarks/audit.ts
```

The audit requires a disposable test database. It starts C++ processes and the API within the isolated network and temporarily postpones other fixture events. To preserve output on Windows, add `-v E:/TaskForge/benchmarks:/source/benchmarks` before `tests` in the `run` command. The audit API raises its own request threshold. The application default remains 300 requests per IP per minute.

## Redis/Kafka audit on 21 October 2026

**Historical timing warning.** The one-worker, two-scheduler sample in the [October audit](results/2026-10-21-audit.json) recorded an impossible mean execution time of −15.34 ms. Discard that sample’s database timing distributions. The original aggregate file lacks the individual timestamps needed to reconstruct them. The client’s throughput measurements used a separate monotonic clock.

The audit ran on an i7-13700H laptop with Docker Desktop on Windows and WSL2, 20 visible CPUs and 7.62 GiB of visible RAM. It used Node.js 22.23.4, GCC 12 in C++20 Debug mode, PostgreSQL 17, Redis 7.4 and Kafka 3.9.1. Each configuration used four lanes per worker, a queue limit of eight and eight concurrent HTTP clients submitting 80 synthetic 10 ms sleep jobs.

| Workers | Schedulers | Submit jobs/s | Observed completion jobs/s | Completion p95 ms | Queue wait p95 ms |
| ------- | ---------- | ------------- | -------------------------- | ----------------- | ----------------- |
| 1       | 1          | 44.45         | 20.15                      | 2165.11           | 2117.18           |
| 2       | 1          | 72.13         | 27.77                      | 1750.65           | 1717.38           |
| 1       | 2          | 69.19         | 18.70                      | excluded          | excluded          |
| 2       | 2          | 75.82         | 34.82                      | 1306.33           | 1283.16           |

The four batches completed without extra attempts or observed database deadlocks. Peak sampled lock waiters were 0, 1, 0 and 0 in table order. Sampling after submission can miss contention. Adding a second scheduler reduced throughput in the single-worker sample. These short runs cannot establish a general scaling factor.

For a 49,921-byte job-detail response, 100 warm cache hits averaged 12.21 ms and 100 forced misses averaged 19.07 ms. Their respective p95 values were 20.06 ms and 29.34 ms. Both paths included authentication, rate limiting and a PostgreSQL version check. The test excluded key deletion time and ran the two groups sequentially. The difference applies to this payload and test environment.

The publisher delivered 1,619 events in 17 batches over 0.784 seconds (2,064.09 events/s), including SQL claims and acknowledgement writes. The consumer reached zero observed lag in 5.480 seconds including startup (295.45 events/s). Kafka used one local broker, three partitions, replication factor one and `acks=all`.

In one worker crash test, a two-second sleep job took 15.66 seconds and three attempts to finish after the worker was killed. The worker’s last heartbeat was still recent enough to allow another assignment. Recovery can exceed the six-second lease.

For the separate complete-stack outage demonstration, set TASKFORGE_TOKEN/TASKFORGE_QUEUE for a disposable local project and run `node benchmarks/stack-faults.mjs`. It really stops/restarts publisher, Kafka and Redis and runs a diamond DAG, then restores services. `results/2026-10-21-stack-faults.json` records the executed outcomes without credentials. This command intentionally disrupts the local demo stack; it is not a production load test.
