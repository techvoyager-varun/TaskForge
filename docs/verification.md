# Verification entry point

Automated tests are in `tests/`. GitHub Actions runs contract and report tests, C++ concurrency checks, isolated PostgreSQL/Redis/Kafka integration tests and Playwright browser scenarios. Clean checkouts need no pre-existing credentials or `.local/` files.

See [TESTING.md](TESTING.md) for commands and [FINAL_ENGINEERING_REPORT.md](FINAL_ENGINEERING_REPORT.md) for executed results, sanitizer caveats and production limitations. Raw measured samples live in `benchmarks/results/2026-10-21-audit.json`; `benchmarks/audit.ts` is their executable workload. The older four benchmark files describe an earlier pre-Redis/Kafka baseline and are not current capacity claims.
