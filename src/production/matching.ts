export type MatchTarget = { id: string; title: string; thread_id?: string | null; version: number };
const noise = new Set(["the", "a", "an", "for", "to", "of", "on", "by", "deadline", "extended", "extension", "cancelled", "canceled", "cancellation", "submission", "update", "reminder"]);
function words(title: string) {
  return new Set((title.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => !noise.has(w)));
}

/** Suggestions only: caller must confirm an account-scoped active target before enqueueing. */
export function suggestTargets(title: string, thread: string | null, targets: MatchTarget[]) {
  const left = words(title);
  return targets.flatMap(target => {
    const right = words(target.title);
    const numbers = (set: Set<string>) => [...set].filter(w => /^\d+$/.test(w)).sort().join(",");
    if (numbers(left) && numbers(right) && numbers(left) !== numbers(right)) return [];
    const shared = [...left].filter(w => right.has(w)).length;
    const similarity = shared / Math.max(1, new Set([...left, ...right]).size);
    // A thread alone is insufficient: newsletters often reuse one conversation for unrelated events.
    if (shared < 2 || similarity < 0.5) return [];
    const sameThread = Boolean(thread && thread === target.thread_id);
    return [{ ...target, score: similarity + (sameThread ? 0.3 : 0), reasons: ["Similar title", ...(sameThread ? ["Same Gmail thread"] : [])] }];
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 3);
}
