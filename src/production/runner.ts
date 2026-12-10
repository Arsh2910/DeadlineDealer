import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { claim, fail } from "./queue.js";
import type { Pipeline } from "./service.js";

export async function runOne(pool: Pool, pipeline: Pipeline): Promise<boolean> {
  const job = await claim(pool);
  if (!job) return false;
  const lock = await pool.connect();
  let acquired = false;
  try {
    acquired = (
      await lock.query(
        "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",
        [job.account_id],
      )
    ).rows[0].acquired;
    if (!acquired) {
      await pool.query(
        "UPDATE jobs SET status='QUEUED',attempts=attempts-1,run_at=now()+interval '2 seconds',lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2",
        [job.id, job.lease_id],
      );
      return true;
    }
    // A disconnected account must not resume a job claimed just before disconnect.
    const account = await pool.query(
      "SELECT connected FROM accounts WHERE id=$1",
      [job.account_id],
    );
    if (!account.rows[0]?.connected) {
      await pool.query(
        "UPDATE jobs SET status='DEAD',error_code='DISCONNECTED' WHERE id=$1 AND lease_id=$2",
        [job.id, job.lease_id],
      );
      return true;
    }
    let renewal: Promise<void> | undefined;
    const heartbeat = setInterval(() => {
      if (renewal) return;
      renewal = pool
        .query(
          "UPDATE jobs SET lease_until=now()+interval '5 minutes' WHERE id=$1 AND lease_id=$2 AND status='RUNNING' AND lease_until>now()",
          [job.id, job.lease_id],
        )
        .then(({ rowCount }) => {
          if (rowCount === 0) {
            clearInterval(heartbeat);
            console.warn(JSON.stringify({ event: "job_lease_not_renewed", jobId: job.id }));
          }
        })
        .catch(() => {
          console.error(JSON.stringify({ event: "job_lease_renewal_failed", jobId: job.id }));
        })
        .finally(() => {
          renewal = undefined;
        });
    }, 30000);
    heartbeat.unref();
    try {
      await pipeline.handle(job);
      console.log(
        JSON.stringify({
          event: "job_finished",
          jobId: job.id,
          kind: job.kind,
        }),
      );
    } catch (error) {
      await fail(pool, job, error);
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }
  } finally {
    try {
      if (acquired)
        await lock.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [
          job.account_id,
        ]);
    } catch (error) {
      // A session whose unlock failed must never return to the pool with the lock.
      lock.release(true);
      throw error;
    }
    lock.release();
  }
  return true;
}

export function startWorker(pool: Pool, pipeline: Pipeline, enabled: boolean) {
  const workerId = randomUUID();
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void>;
  let heartbeatWork: Promise<void> | undefined;
  const updateHeartbeat = () => {
    if (heartbeatWork) return;
    heartbeatWork = (async () => {
      try {
        await pool.query(
          "INSERT INTO worker_heartbeats(id) VALUES($1) ON CONFLICT(id) DO UPDATE SET seen_at=now()",
          [workerId],
        );
        await pool.query(
          "DELETE FROM worker_heartbeats WHERE seen_at<now()-interval '1 day'",
        );
      } catch {
        console.error(JSON.stringify({ event: "worker_heartbeat_failed", workerId }));
      } finally {
        heartbeatWork = undefined;
      }
    })();
  };
  updateHeartbeat();
  const heartbeatTimer = setInterval(updateHeartbeat, 30000);
  heartbeatTimer.unref();

  const tick = async () => {
    if (stopping) return;
    try {
      if (enabled) {
        await pipeline.schedule();
        if (!stopping) await runOne(pool, pipeline);
      }
    } catch {
      console.error(
        JSON.stringify({
          event: "worker_tick_failed",
          code: "DATABASE_OR_WORKER_ERROR",
        }),
      );
    } finally {
      if (!stopping)
        timer = setTimeout(() => {
          active = tick();
        }, 1000);
    }
  };
  active = tick();
  return async () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    clearInterval(heartbeatTimer);
    await Promise.all([active, heartbeatWork]);
    await pool.query("DELETE FROM worker_heartbeats WHERE id=$1", [workerId]);
  };
}
