BEGIN;

CREATE OR REPLACE FUNCTION next_assignment(w uuid) RETURNS TABLE(job_id uuid,attempt_no integer,type text,payload jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;
BEGIN
 SELECT x.* INTO j FROM jobs x JOIN job_attempts a ON a.job_id=x.id AND a.attempt_no=x.attempt_no
 WHERE x.worker_id=w AND x.status='RUNNING' AND x.lease_until>clock_timestamp() AND a.status='ASSIGNED'
 ORDER BY x.created_at FOR UPDATE OF x SKIP LOCKED LIMIT 1;
 -- A candidate can expire while being sorted, before LockRows runs.
 IF NOT FOUND OR LEAST(j.lease_until,j.deadline_at)<=clock_timestamp() THEN RETURN; END IF;
 UPDATE job_attempts SET status='RUNNING',started_at=clock_timestamp()
 WHERE job_attempts.job_id=j.id AND job_attempts.attempt_no=j.attempt_no AND status='ASSIGNED';
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO execution_logs(job_id,attempt_no,level,message) VALUES(j.id,j.attempt_no,'info','Handler started');
 RETURN QUERY SELECT j.id,j.attempt_no,j.type,j.payload;
END $$;

-- Check the clock *after* taking the job lock. An UPDATE predicate can be
-- evaluated before waiting on a lock-only transaction and never rechecked.
-- Only an attempt accepted by next_assignment may renew or report an outcome.
CREATE FUNCTION lock_active_attempt(j uuid,w uuid,a integer) RETURNS text
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE state text; expires timestamptz;
BEGIN
 SELECT x.status,LEAST(x.lease_until,x.deadline_at) INTO state,expires
 FROM jobs x JOIN job_attempts t ON t.job_id=x.id AND t.attempt_no=x.attempt_no
 WHERE x.id=j AND x.worker_id=w AND x.attempt_no=a AND x.status IN ('RUNNING','CANCEL_REQUESTED')
 AND t.worker_id=w AND t.status='RUNNING' FOR UPDATE OF x;
 IF NOT FOUND OR expires<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN state;
END $$;
REVOKE ALL ON FUNCTION lock_active_attempt(uuid,uuid,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION renew_lease(j uuid,w uuid,a integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE state text;
BEGIN
 state=lock_active_attempt(j,w,a);
 -- Tell the worker about a cancellation without postponing crash recovery.
 IF state='RUNNING' THEN
  UPDATE jobs SET lease_until=LEAST(clock_timestamp()+interval '6 seconds',deadline_at) WHERE id=j;
 END IF;
 RETURN state;
END $$;

CREATE OR REPLACE FUNCTION finish_job(j uuid,w uuid,a integer,outcome text,output jsonb,failure text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE state text;
BEGIN
 state=lock_active_attempt(j,w,a);
 IF state IS NULL THEN RETURN false; END IF;
 -- A cancellation committed just before a worker's success must win, including
 -- the reason in attempt history. The C++ worker sends an empty string on success.
 IF state='CANCEL_REQUESTED' THEN failure='cancellation requested'; END IF;
 PERFORM settle_attempt(j,outcome,output,NULLIF(failure,''));
 RETURN true;
END $$;
COMMIT;
