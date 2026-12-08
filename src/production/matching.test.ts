import { describe, expect, it } from "vitest";
import { suggestTargets } from "./matching.js";

const targets = [
  { id: "a", title: "DBMS Assignment 3 submission", thread_id: "thread", version: 2 },
  { id: "b", title: "DBMS Assignment 4 submission", thread_id: "thread", version: 1 },
  { id: "c", title: "Backend internship application", thread_id: "other", version: 1 },
];
describe("deadline target suggestions", () => {
  it("ranks a matching title and thread without conflating assignment numbers", () => {
    const suggestions = suggestTargets("DBMS Assignment 3 deadline extended", "thread", targets);
    expect(suggestions.map(s => s.id)).toEqual(["a"]);
    expect(suggestions[0]?.reasons).toContain("Same Gmail thread");
  });
  it("does not match unrelated items just because their thread matches", () => {
    expect(suggestTargets("Scholarship application", "thread", targets)).toEqual([]);
  });
  it("offers tied suggestions in a deterministic order, without selecting a target", () => {
    const result = suggestTargets("DBMS Assignment 3", null, [targets[0]!, { ...targets[0]!, id: "d" }]);
    expect(result.map(s => s.id)).toEqual(["a", "d"]);
    expect(result.every(s => s.reasons.includes("Similar title"))).toBe(true);
  });
});
