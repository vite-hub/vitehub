import { createHash } from "node:crypto";
import type { AgentActivityUpdate } from "@vite-hub/agent/channels";
import * as v from "valibot";
import { approvalRequirement } from "../approval.ts";
import type { Snapshot } from "./store.ts";

export const statusOutboxPrefix = "status-outbox:v1:";
export const statusWriterPrefix = "status-writers:v1:";
export const statusSentPrefix = "status-sent:v1:";
export const workerBlockerPrefix = "worker-blocker:v1:";
export const statusTargetKey = (snapshot: { repository: string; number: number }): string => `${snapshot.repository}#${snapshot.number}`;

export interface StatusDelivery {
  version: string;
  contentKey: string;
  repository: string;
  number: number;
  head: string;
  precedingHead?: string;
  projection?: true;
  workerLease?: string;
  generation: number;
  text: string;
  attempts: number;
  nextAt: number;
  lease?: string;
  leaseUntil?: number;
  lastError?: string;
  /** When the pass runs again. Set for a retry that found nothing wrong with the pull request, such as a network error. */
  retryAt?: number;
  activity: {
    runId: string;
    status: "queued" | "running" | "failed" | "completed" | "waiting";
    startedAt?: string;
    updatedAt: string;
    links: Array<{ label: string; url: string }>;
    tasks: never[];
    summary: string;
  };
}

export const statusDeliverySchema: v.GenericSchema<unknown, StatusDelivery> = v.object({
  version: v.string(), contentKey: v.string(), repository: v.string(), number: v.number(),
  head: v.string(), precedingHead: v.optional(v.string()), generation: v.number(), text: v.string(), attempts: v.number(), nextAt: v.number(),
  projection: v.optional(v.literal(true)),
  workerLease: v.optional(v.string()),
  lease: v.optional(v.string()), leaseUntil: v.optional(v.number()),
  lastError: v.optional(v.string()),
  retryAt: v.optional(v.number()),
  activity: v.object({
    runId: v.string(), status: v.picklist(["queued", "running", "failed", "completed", "waiting"]), startedAt: v.optional(v.string()),
    updatedAt: v.string(), links: v.array(v.object({ label: v.string(), url: v.string() })),
    tasks: v.array(v.never()), summary: v.string(),
  }),
});

export const statusAcknowledgementSchema: v.GenericSchema<unknown, { contentKey: string; generation?: number; runId: string; status: StatusDelivery["activity"]["status"]; retryAt?: number }> = v.object({ contentKey: v.string(), generation: v.optional(v.number()), runId: v.string(), status: v.picklist(["queued", "running", "failed", "completed", "waiting"]), retryAt: v.optional(v.number()) });

/** Project only the current head's scheduler decision and verified repair into the managed comment. */
export function babysitterActivity(pending: StatusDelivery, snapshot: Snapshot): StatusDelivery["activity"] & { notice: NonNullable<AgentActivityUpdate["notice"]> } {
  const { activity, head } = pending;
  const revision = head.slice(0, 7);
  const repair = snapshot.lastRepair?.head === head ? snapshot.lastRepair : undefined;
  const wait = activity.status === "waiting" ? snapshot.wait : undefined;
  const notice = (title: string, summary: string, action = false) => ({
    ...activity, summary,
    notice: {
      title, revision, updateOnly: !action && !(repair && wait),
      details: repair ? {
        title: "Last repair",
        body: `Pushed ${revision}. ${repair.summary === summary ? "" : repair.summary}`.trim(),
        link: repair.session ? { label: "View session", url: repair.session } : undefined,
      } : undefined,
    },
  });
  if (snapshot.pr?.state === "closed") return notice(snapshot.pr.merged ? "Merged" : "Closed", "");
  if (activity.status === "completed") return notice(snapshot.mergedHead === head ? "Merged" : "Done", activity.summary);
  if (activity.status === "failed") return notice("Retrying", activity.summary);
  if (activity.status === "queued") return notice("Queued", "Babysitter will review the latest changes.");
  if (activity.status === "running") return notice("In progress", "Babysitter is reviewing this pull request.");
  if (!wait) return notice("Waiting", activity.summary);
  if (wait.reasonCode === "merge-approval") return notice("Needs maintainer approval", wait.reason, true);
  if (wait.reasonCode === "merge-action") return notice("Action needed to merge", wait.reason, true);
  if (wait.reasonCode === "merge") {
    const approval = approvalRequirement(head);
    if (wait.reason.startsWith(approval)) {
      const changes = wait.reason.slice(approval.length).replace(/^: /, "");
      return notice("Needs maintainer approval", `${changes ? `${changes}. ` : ""}A maintainer with write access must approve this commit. Babysitter will recheck automatically.`, true);
    }
    return notice("Waiting to merge", wait.reason);
  }
  if (wait.reasonCode === "review-threads") return notice("Needs review", activity.summary, true);
  if (wait.reasonCode === "automatic" || wait.reasonCode === "ci-queue" || wait.retryAt && (wait.reasonCode?.startsWith("install-") || wait.reasonCode === "placement-capacity")) return notice("Waiting", activity.summary);
  if (wait.kind === "external" || wait.reasonCode === "action") {
    const summary = ["stack-parent", "native-stack-trunk", "unverified-counterpart", "draft", "non-default-base"].includes(wait.reason) ? activity.summary : wait.reason;
    if (wait.wake?.kind === "pull-request") {
      const { repository, number } = wait.wake;
      return notice(`Waiting on ${repository}#${number}`, summary);
    }
    if (wait.wake) return notice("Waiting on checks", summary);
    return notice("Action needed", summary, true);
  }
  if (wait.reasonCode === "reviewed") return notice("Review complete", "Babysitter will recheck merge requirements.");
  if (wait.reason === "review-push-budget") return notice("Needs review", activity.summary, true);
  if (repair && repair.summary === activity.summary) return notice("Repair pushed", "Babysitter will recheck this commit.");
  return notice("Waiting", activity.summary);
}

/** Describe current work without replacing the saved result or handling evidence. */
export function statusProjectionText(snapshot: Snapshot): string {
  if (snapshot.pr?.state === "closed") return snapshot.pr.merged === true ? "Pull request merged." : "Pull request closed.";
  if (snapshot.status === "terminal") return "Pull request is outside the configured filter.";
  if (snapshot.status === "working" && snapshot.lease) return "Pull request repair is claimed.";
  return "New pull request evidence is queued.";
}

export function statusContentKey(snapshot: Snapshot, head: string | undefined = snapshot.wait?.headSha ?? snapshot.pr?.head?.sha): string {
  return resultKey(snapshot, head);
}

function resultKey(snapshot: Snapshot, head: string | undefined, legacyGeneration?: number): string {
  const identity = legacyGeneration === undefined ? [head] : [head, legacyGeneration];
  const { status, lastResult, wait, mergedHead } = snapshot;
  return createHash("sha256").update(JSON.stringify([...identity, status, lastResult, wait?.reasonCode, wait?.reason, wait?.wake, mergedHead])).digest("hex");
}

/** The publisher and acknowledgement transaction use the same snapshot fence. */
export function isStatusDeliveryCurrent(pending: StatusDelivery, snapshot: Snapshot | undefined): boolean {
  if (!snapshot || snapshot.pr?.head?.sha !== pending.head
    || snapshot.lease && (!pending.projection || snapshot.status !== "terminal" && pending.workerLease !== snapshot.lease)) return false;
  if (pending.projection) return snapshot.generation === pending.generation && pending.text === statusProjectionText(snapshot);
  if (snapshot.status === "terminal" && pending.activity.status !== "completed") return false;
  const repairHeadObserved = pending.precedingHead
    && snapshot.status === "waiting" && snapshot.wait?.headSha === pending.head
    && snapshot.generation === pending.generation + 1
    && snapshot.reasons.every(reason => reason === "bootstrap" || reason === "pull_request:synchronize");
  const terminalResult = snapshot.status === "terminal" && pending.activity.status === "completed";
  const acknowledgedWait = snapshot.status === "waiting" && snapshot.generation === snapshot.handled;
  const sameGeneration = snapshot.generation === pending.generation;
  if (snapshot.lastResult !== pending.text || !(sameGeneration || acknowledgedWait || repairHeadObserved || terminalResult)) return false;
  return pending.contentKey === statusContentKey(snapshot, pending.head)
    || sameGeneration && pending.contentKey === resultKey(snapshot, pending.head, pending.generation);
}
