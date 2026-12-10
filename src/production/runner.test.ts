import type { Pool } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { claim } from "./queue.js";
import { startWorker } from "./runner.js";
import type { Pipeline } from "./service.js";

vi.mock("./queue.js", () => ({ claim: vi.fn(), fail: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("keeps sending heartbeats during a slow tick and stops before claiming another job", async () => {
  vi.useFakeTimers();
  const query = vi.fn().mockResolvedValue({ rowCount: 1 });
  const pool = { query } as unknown as Pool;
  let finishScheduling!: () => void;
  const schedule = vi.fn(() => new Promise<void>((resolve) => {
    finishScheduling = resolve;
  }));
  const pipeline = { schedule } as unknown as Pipeline;
  const stop = startWorker(pool, pipeline, true);

  await vi.advanceTimersByTimeAsync(30000);
  const heartbeats = () => query.mock.calls.filter(([sql]) =>
    (sql as string).startsWith("INSERT INTO worker_heartbeats"),
  );
  expect(heartbeats()).toHaveLength(2);
  expect(claim).not.toHaveBeenCalled();

  const stopped = stop();
  finishScheduling();
  await stopped;
  await vi.advanceTimersByTimeAsync(30000);

  expect(heartbeats()).toHaveLength(2);
  expect(schedule).toHaveBeenCalledOnce();
  expect(claim).not.toHaveBeenCalled();
  expect(query).toHaveBeenLastCalledWith(
    "DELETE FROM worker_heartbeats WHERE id=$1", [expect.any(String)],
  );
});
