import type { Snapshot } from "./inbox/store.ts";

export function changedEvidence(before: Snapshot, after: Snapshot): string[] {
  const changes: string[] = [];
  if (before.pr?.head?.sha !== after.pr?.head?.sha) changes.push("head");
  if (before.pr?.base?.ref !== after.pr?.base?.ref) changes.push("base");
  for (const field of ["title", "body", "draft"] as const) if (before.pr?.[field] !== after.pr?.[field]) changes.push(`pr.${field}`);
  for (const field of ["comments", "reviews", "reviewComments", "checks", "statuses"] as const) {
    for (const [key, value] of Object.entries(after[field])) {
      if (JSON.stringify(before[field][key]) !== JSON.stringify(value)) changes.push(`${field}:${key}`);
    }
  }
  const threads = new Map(before.threads.map(thread => [String(thread.node_id ?? thread.id), JSON.stringify(thread)]));
  for (const thread of after.threads) {
    const id = String(thread.node_id ?? thread.id);
    if (threads.get(id) !== JSON.stringify(thread)) changes.push(`threads:${id}`);
  }
  return changes.length > 20 ? [...changes.slice(0, 20), `+${changes.length - 20} more`] : changes;
}

export function carryWorkerResolutions(claimed: Snapshot["threads"], current: Snapshot["threads"] | undefined): Snapshot["threads"] {
  const latest = new Map<string, Snapshot["threads"][number]>();
  for (const thread of current ?? []) {
    const id = String(thread.node_id ?? thread.id);
    if (!latest.has(id)) latest.set(id, thread);
  }
  return claimed.map(thread => {
    const match = latest.get(String(thread.node_id ?? thread.id));
    return match?.resolutionSource === "worker" && match.isResolved === true
      ? { ...thread, isResolved: true, resolutionSource: match.resolutionSource, resolutionObservedAt: match.resolutionObservedAt } : thread;
  });
}
