# Lifecycle events and replay

PostgreSQL and the custom C++ scheduler remain responsible for durable job assignment. Kafka carries lifecycle facts to derived analytics. Losing Kafka connectivity delays analytics; it does not block a job transaction after the PostgreSQL outbox insert succeeds.

## Capture and delivery

Migration 005 installs database triggers, so API changes and C++ procedure changes use the same event contract. A rollback removes both the state change and its outbox events. Existing jobs/workflows receive current-state snapshot events during migration. Payloads, results, token hashes and raw error messages are excluded from envelopes. Events have UUID identity, schema_version 1, project/aggregate identity, monotonic aggregate version, timestamp, type and a compact body.

Captured facts include JOB_CREATED, JOB_READY, JOB_ASSIGNED, JOB_STARTED, JOB_COMPLETED, JOB_FAILED, JOB_RETRIED, JOB_CANCEL_REQUESTED, JOB_CANCELLED, workflow transitions and WORKER_OFFLINE. Failed attempts are represented by JOB_FAILED when the job enters retry wait or dead letter. Worker offline detection records a heartbeat threshold crossing once; a subsequent heartbeat permits the next crossing to be reported. Detection runs in the publisher and can be delayed while that process is stopped.

The independently restartable publisher claims up to 100 rows with SKIP LOCKED and a random claim token, committing a 30-second lease before contacting Kafka. It sends aggregate-type/UUID keys to a three-partition topic with acks=all. Only a successful broker acknowledgement permits a conditional PostgreSQL delivery update with that claim token. Failures clear the claim and back off up to 60 seconds. An abandoned claim becomes reclaimable after expiry. An acknowledgement lost between Kafka and PostgreSQL can duplicate publication. Kafka's idempotent producer does not remove that cross-system crash window.

Keys keep an aggregate on one Kafka partition. Multiple publishers, batch return order and retries can still reorder lifecycle versions. Consumers must accept duplicate and out-of-order records; strict lifecycle arrival order is not promised.

## Consumer effects

`apps/events/src/pipeline.ts` maintains a PostgreSQL inbox keyed by namespace/event UUID. Inbox insertion, project-scoped analytics upsert, event counts and consumed offset commit in one database transaction. A projection changes only when the incoming state_version is greater than the stored version. Kafka offsets are committed after the handler succeeds. A crash between the SQL commit and Kafka commit repeats delivery safely. This protects these derived database effects; it does not provide exactly-once external job effects.

The publisher, replay tool and consumer share the [version 1 event schema](../apps/events/src/events.ts). Job and workflow IDs and project IDs in the body must match their respective envelope fields. The schema checks the status against the event type and accepts only the metadata emitted by migration 005. A `WORKER_OFFLINE` event has a null project ID and carries the worker ID and heartbeat timestamp. Versions are positive decimal strings in PostgreSQL's signed `bigint` range.

For invalid Kafka records, the consumer records the topic, partition and offset in `consumer_failures` and advances the position in the same transaction. Original bytes remain in Kafka during retention. A failed database transaction leaves the record unacknowledged for retry. Monitor failure counts alongside lag and outbox age. A consumer can reach zero lag even when some records were quarantined.

`consumer:live` availability depends on consumer lifecycle/heartbeat state as well as successful broker/SQL observation. A reachable admin client does not prove a consumer is running. Observed lag compares Kafka end offsets with durable projection offsets; it can differ briefly from Kafka's group-committed lag. Health expires after 15 seconds. Missing/unavailable lag is null, not zero. Broker lag is shared-deployment metadata; outbox and analytics counts are scoped to the authenticated project. Pipeline heartbeat/error counts are operational shared data.

## Rebuild derived state

Run these commands from the repository root with the Compose stack running. The live namespace `live` and Kafka group `taskforge-analytics-live-v1` are reserved for each other. Sharing the live group would divert partitions away from the live projection. Choose a new namespace and group for each rebuild. A reused group resumes its committed offsets.

### Replay retained Kafka messages

Read the default topic from the earliest record still available under its seven-day retention policy.

```sh
docker compose run --rm --no-deps -e PROJECTION_NAMESPACE=rebuild_01 -e KAFKA_GROUP=taskforge-rebuild-01 consumer
```

The consumer continues reading new messages until stopped with Ctrl+C. Its projection is separate from the dashboard's live data. For older events, use the outbox snapshot below.

### Replay a PostgreSQL outbox snapshot

Use a fresh `taskforge.replay.<name>` topic for each snapshot. The live publisher and live projection reject this prefix. The replay command runs with the publisher's database login, takes a read-only repeatable-read snapshot and preserves the original event IDs and delivery markers.

```sh
docker compose run --rm --no-deps publisher node dist/replay-events.mjs taskforge.replay.demo01
```

Wait for the command to finish successfully and save the `published` count from its JSON output. If it fails, choose another topic and retry. An interrupted run can leave a partial topic, and the tool refuses to reuse an existing one. The consumer requires the replay topic to exist before it starts.

```sh
docker compose run --rm --no-deps -e KAFKA_TOPIC=taskforge.replay.demo01 -e PROJECTION_NAMESPACE=retained_01 -e KAFKA_GROUP=taskforge-retained-01 consumer
```

In another terminal, check the snapshot consumer while it runs.

```sh
docker compose exec -T db psql -U taskforge_owner -d taskforge -c "SELECT lag, (SELECT count(*) FROM processed_events WHERE namespace='retained_01') AS processed, (SELECT count(*) FROM consumer_failures WHERE namespace='retained_01') AS quarantined FROM pipeline_health WHERE component='consumer:retained_01' AND available AND heartbeat_at > now() - interval '15 seconds'"
```

Wait for a row with zero lag, zero quarantined records and a processed count equal to `published`. Then stop the snapshot consumer with Ctrl+C. The snapshot excludes later changes and may include events for terminal jobs already removed by job retention. Long snapshots can delay vacuum, so use a maintenance window for large archives.

## Deployment boundaries

Compose uses the official Apache Kafka 3.9.1 JVM image in single-node KRaft mode, a persistent volume and no published Kafka port. A one-shot volume initializer assigns its directory to Kafka's non-root UID. Publisher and consumer have separate PostgreSQL credentials and cannot change jobs. Topic retention is seven days; outbox/inbox/projections currently have no automatic retention. Monitor disk growth and design coordinated retention before long-running deployment.

The internal Kafka network uses PLAINTEXT without SASL/ACLs and assumes trusted service hosts. One broker and replication factor one provide persistence across process restart, not broker/disk fault tolerance. Production requires authenticated encrypted transport, broker ACLs, replication, backups and capacity planning. The image and client are pinned by version ranges/tags, not immutable digests.

Tests exercise real broker acknowledgements, transaction rollback, publication failure/restart, acknowledgement loss, duplicate effects, out-of-order unique events, poison schemas, stopped-consumer status, consumer restart, retained outbox replay and independent projection rebuild. See TESTING.md and benchmarks/results for executed evidence.
