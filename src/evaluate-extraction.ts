import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { evaluationCases } from "./extraction/evaluation-cases.js";
import { evaluateResult, summarize, type EvaluationRow } from "./extraction/evaluation.js";
import { extractDeadline } from "./extraction/extraction-service.js";

const live = process.argv.includes("--live");
const requested = process.argv.find(a => a.startsWith("--case="))?.slice(7);
const cases = requested ? evaluationCases.filter(c => c.id === requested) : evaluationCases;
if (!cases.length) throw new Error("Unknown evaluation case");
const rows: EvaluationRow[] = [];
for (const test of cases) {
  let output: unknown = test.reference;
  if (live) {
    try { output = await extractDeadline(test.input); }
    catch { output = null; }
  }
  const result = evaluateResult(test, output);
  rows.push(result);
  console.log(`${result.passed ? "PASS" : "FAIL"} ${test.id}${result.issues.length ? ": " + result.issues.join("; ") : ""}`);
}
const report = { mode: live ? "live-provider-synthetic-emails" : "reference-replay-not-model-quality", provider: live ? process.env.AI_PROVIDER ?? "ollama" : null,
  model: live ? ((process.env.AI_PROVIDER ?? "ollama") === "gemini" ? process.env.GEMINI_MODEL ?? "default" : process.env.OLLAMA_MODEL ?? "qwen3.5:4b") : null,
  generatedAt: new Date().toISOString(), summary: summarize(rows), cases: rows };
await mkdir("reports", { recursive: true });
await writeFile(`reports/extraction-${live ? "live" : "replay"}.json`, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report.summary, null, 2));
if (!live) console.log("Reference replay checks scoring and fixtures only. Run npm run eval:live to measure your configured provider on synthetic emails.");
if (rows.some(r => !r.passed)) process.exitCode = 1;
