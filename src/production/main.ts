import { configuration } from "./config.js";
import { createPool, migrate } from "./db.js";
import { googleFactory } from "./google.js";
import { Pipeline } from "./service.js";
import { startWorker } from "./runner.js";
import { createApp } from "./app.js";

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
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    const watchdog = setTimeout(() => process.exit(1), 150000);
    watchdog.unref();
    if (server)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    await stop();
    await pool.end();
    clearTimeout(watchdog);
  };
  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });
}
void main().catch(() => {
  console.error(
    JSON.stringify({
      event: "startup_failed",
      message: "Check validated configuration, PostgreSQL and migrations.",
    }),
  );
  process.exitCode = 1;
});
