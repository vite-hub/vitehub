/**
 * What an accepted merge queue request waits for.
 *
 * GitHub's removal event does not name the request or the pull request head, so the request stays held until the pull
 * request merges, closes or changes head. One case releases it: the latest queue event is a removal by GitHub's queue
 * itself, after the request, and two hours passed. The third such removal of a head holds it too. A removal by anyone
 * else, or for a reason that is not listed here, never releases it.
 */
import * as v from "valibot";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import type { ReadGraphql } from "./inbox/snapshot-sync.ts";

const queueActor = "github-merge-queue";
const queueReasons = new Map([["failed_checks", "its checks failed"], ["merge_conflict", "it conflicts with the base"], ["checks_timed_out", "its checks took too long"], ["stack_invalidated", "another pull request of its stack failed"]]);
const maxDrops = 3;
const requestAgainMs = 2 * 60 * 60_000;
const unexplainedMs = 30 * 60_000;

const queueEntrySchema = v.object({ repository: v.object({ pullRequest: v.object({
  state: v.string(), headRefOid: v.string(), mergeQueueEntry: v.nullable(v.object({ id: v.string() })),
  timelineItems: v.optional(v.object({ nodes: v.array(v.object({
    __typename: v.string(), createdAt: v.optional(v.string()), reason: v.nullish(v.string()), actor: v.nullish(v.object({ __typename: v.string(), login: v.string() })),
  })) })),
}) }) });
type MergeQueueEntry = v.InferOutput<typeof queueEntrySchema>["repository"]["pullRequest"];
type QueueEvent = NonNullable<MergeQueueEntry["timelineItems"]>["nodes"][number];

const queueEntryQuery = `query BabysitterMergeQueueEntry($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  state headRefOid mergeQueueEntry{id}
  timelineItems(last:20,itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT]){nodes{__typename ... on RemovedFromMergeQueueEvent{createdAt reason actor{__typename login}}}}
}}}`;

export async function readMergeQueueEntry(graphql: ReadGraphql, repository: string, number: number): Promise<MergeQueueEntry> {
  const [owner = "", name = ""] = repository.split("/");
  const response = await graphql(queueEntryQuery, { owner, name, number });
  if (isRuntimeRecord(response) && Array.isArray(response.errors) && response.errors.length > 0) {
    const messages = response.errors.map(error => isRuntimeRecord(error) && hasRuntimeType(error.message, "string") ? error.message : String(error));
    throw presetsErrorDiagnostics.PRESETS_BABYSITTER_MERGE_QUEUE_QUERY_FAILED({ errors: messages.join("; ") });
  }
  return v.parse(queueEntrySchema, isRuntimeRecord(response) && "data" in response ? response.data : response).repository.pullRequest;
}

/** `since` is when the Babysitter first requested the merge of this head. */
export function mergeQueueWait(entry: MergeQueueEntry, request: { head: string; startedAt: number; since: number }, now: number): { reason: string; retryAt?: number; blocker?: { reasonCode: string } } | undefined {
  const events = entry.timelineItems?.nodes ?? [];
  const removedAt = (event?: QueueEvent) => event?.__typename === "RemovedFromMergeQueueEvent" ? Date.parse(event.createdAt ?? "") : Number.NaN;
  const dropReason = (event?: QueueEvent) => event?.actor?.__typename === "Bot" && event.actor.login === queueActor ? queueReasons.get(event.reason ?? "") : undefined;
  const last = events.at(-1);
  const removal = !entry.mergeQueueEntry && removedAt(last) > request.startedAt ? last : undefined;
  const dropped = dropReason(removal);
  const drops = events.filter(event => removedAt(event) > request.since && dropReason(event)).length;
  if (dropped && drops < maxDrops) {
    const retryAt = removedAt(removal) + requestAgainMs;
    return now < retryAt ? { reason: `The merge queue dropped this pull request because ${dropped}. The Babysitter checks everything again at ${new Date(retryAt).toISOString()} and requests the merge only if it still passes.`, retryAt } : undefined;
  }
  const explained = dropped || removal?.actor?.__typename === "User";
  if (entry.mergeQueueEntry || (!explained && now - (removal ? removedAt(removal) : request.startedAt) < unexplainedMs)) return { reason: "Waiting for a definitive GitHub merge queue outcome." };
  const cause = dropped ? `The merge queue dropped this pull request ${drops} times, the last time because ${dropped}`
    : removal ? `${removal.actor?.login ?? "An account that GitHub does not name"} removed this pull request from the merge queue (reason from GitHub: ${removal.reason ?? "none"})`
      : "This pull request is not in the merge queue, and GitHub lists no removal after the Babysitter's request";
  return {
    reason: `${cause}. The Babysitter does not request the merge of ${request.head.slice(0, 7)} again. A maintainer must add it to the merge queue, or push a new commit.`,
    blocker: { reasonCode: "merge-action" },
  };
}
