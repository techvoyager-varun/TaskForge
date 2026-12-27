#include <taskforge/database.hpp>
#include <taskforge/runtime.hpp>
#include <queue>

namespace {
void dispatch_rounds(taskforge::Database& database) {
    using namespace taskforge;
    const auto workers = database.query(
        "SELECT id,capacity FROM workers WHERE NOT draining "
        "AND heartbeat_at>clock_timestamp()-interval '10 seconds' ORDER BY heartbeat_at,id");
    struct Candidate { int row; int slots; };
    std::queue<Candidate> candidates;
    for (int i = 0; i < workers.rows() && !interrupted; ++i)
        candidates.push({i, std::stoi(workers.get(i, 1))});

    // Offer one job per worker per round. Requeue only successful candidates
    // with remaining slots, so an empty queue costs one probe per worker.
    while (!candidates.empty() && !interrupted) {
        const auto [row, slots] = candidates.front();
        candidates.pop();
        const auto assigned = database.query("SELECT * FROM dispatch_job($1::uuid)", {workers.get(row, 0)});
        if (!assigned.rows()) continue;
        log("job.assigned", {{"job_id", assigned.get(0, 0)}, {"attempt", assigned.get(0, 1)}});
        if (slots > 1) candidates.push({row, slots - 1});
    }
}
}

int main() {
    using namespace taskforge;
    install_signals();
    try {
        const auto uri = environment("DATABASE_URL");
        log("scheduler.started");
        while (!interrupted) {
            try {
                Database database(uri);
                while (!interrupted) {
                    database.query("SELECT maintain_jobs()");
                    dispatch_rounds(database);
                    pause({}, std::chrono::milliseconds(100));
                }
            } catch (const std::exception& error) {
                log("scheduler.database_error", {{"message", error.what()}});
                pause({}, std::chrono::milliseconds(1000));
            }
        }
        log("scheduler.stopped");
        return 0;
    } catch (const std::exception& error) {
        log("scheduler.fatal", {{"message", error.what()}}); return 1;
    }
}
