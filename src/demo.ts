import express from "express";
import { view } from "./production/view.js";
import { demoData } from "./production/demo-data.js";
const app = express();
app.disable("x-powered-by");
app.get("/", (req, res) => {
  const data = demoData();
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Cache-Control", "no-store");
  res.send(view(data.messages, data.deadlines, "", false, false, { timezone: "Asia/Kolkata", preferences: {} }, {
    readOnly: true, health: data.health, filter: typeof req.query.filter === "string" ? req.query.filter : "review", query: typeof req.query.q === "string" ? req.query.q.slice(0, 100) : "",
  }));
});
const port = Number(process.env.DEMO_PORT ?? 3002);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid DEMO_PORT");
app.listen(port, "127.0.0.1", () => console.log(`Synthetic demo: http://127.0.0.1:${port}`));
