import { configuration } from "./config.js";
import { createPool, migrate } from "./db.js";
import { googleFactory } from "./google.js";
import { Pipeline } from "./service.js";
import { startWorker } from "./runner.js";
import { createApp } from "./app.js";
import { startupError } from "./startup-error.js";

async function main() {
  const config = configuration();
  const pool = createPool(config.DATABASE_URL);
  pool.on("error", () =>
    console.error(JSON.stringify({ event: "database_pool_error" })),
  );
  if (process.argv.includes("--migrate")) {
    try {
      await migrate(pool);
      console.log("Database migrations applied");
    } finally {
      await pool.end();
    }
    return;
  }
  const pipeline = new Pipeline(pool, config, googleFactory(pool, config));
  let stop = async () => {};
  if (process.argv.includes("--worker") || process.argv.includes("--all"))
    stop = startWorker(
      pool,
      pipeline,
      config.ENABLE_REAL_EMAIL_EXTRACTION === "true",
    );
  const server = process.argv.includes("--worker")
    ? null
    : createApp(pool, config, pipeline).listen(config.PORT, config.HOST, () =>
        console.log(`DeadlineDealer: ${config.APP_ORIGIN}`),
      );
  let closing = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    console.log(JSON.stringify({ event: "shutdown_started", signal }));
    const watchdog = setTimeout(() => {
      console.error(JSON.stringify({ event: "shutdown_timed_out" }));
      process.exit(1);
    }, 150000);
    watchdog.unref();

    const phases = [
      ["worker", stop()],
      ["http", server ? new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      }) : Promise.resolve()],
    ] as const;
    const results = await Promise.allSettled(phases.map(([, work]) => work));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        console.error(JSON.stringify({ event: "shutdown_failed", phase: phases[index][0] }));
        process.exitCode = 1;
      }
    }
    try {
      await pool.end();
    } catch {
      console.error(JSON.stringify({ event: "shutdown_failed", phase: "database" }));
      process.exitCode = 1;
    } finally {
      clearTimeout(watchdog);
    }
  };
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}
void main().catch((error: unknown) => {
  console.error(JSON.stringify(startupError(error)));
  process.exitCode = 1;
});
