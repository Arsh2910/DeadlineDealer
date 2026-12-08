import { expect, it } from "vitest";
import { view } from "./view.js";
import { demoData } from "./demo-data.js";
it("renders evidence, matching explanations, recovery, escaped edits and local dates", () => {
  const data = demoData();
  data.messages[0]!.subject = '<script>alert(1)</script>';
  data.messages[0]!.extraction!.title = '<script>alert(1)</script>';
  const html = view(data.messages, data.deadlines, "csrf", true, true, { timezone: "Asia/Kolkata", preferences: {} }, { filter: "all", health: data.health });
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("Evidence from email");
  expect(html).toContain("MODEL_TIMEOUT");
  expect(html).toContain("eligible");
  expect(html).toContain('name="title"');
  expect(html).toContain('name="timezone"');
});
it("does not preselect a suggested change target, and makes demo mutation-free", () => {
  const data = demoData();
  const render = (readOnly: boolean) => view(data.messages, data.deadlines, "csrf", true, true, { timezone: "Asia/Kolkata", preferences: {} }, { readOnly });
  expect(render(false)).toContain("Same Gmail thread");
  expect(render(false)).not.toMatch(/<option[^>]+\sselected[\s=>]/);
  expect(render(true)).not.toContain('method="post"');
  expect(render(true)).toContain("Demo · synthetic data");
});
