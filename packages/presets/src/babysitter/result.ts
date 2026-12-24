import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import type {
  BabysitterPassResult,
  BabysitterPassWait,
  BabysitterPassWake,
} from "../babysitter.ts";
import type { AutomatedReviewClass } from "./inbox/budgets.ts";
import { parseCounterpartRequest } from "./counterpart.ts";
import { parseCodeReviewReport } from "./code-review.ts";

export interface BabysitterResultDiagnostic {
  code: "invalid-wait" | "invalid-wake" | "invalid-reviewed-head" | "invalid-counterpart" | "invalid-code-review";
  field: string;
}

const babysitterSha = /^[a-f0-9]{40,64}$/;
const automatedReviewClasses: readonly unknown[] = ["P0", "P1", "P2", "P3", "none"] satisfies AutomatedReviewClass[];
const isAutomatedReviewClass = (value: unknown): value is AutomatedReviewClass => automatedReviewClasses.includes(value);
const validSha = (value: unknown): value is string =>
  hasRuntimeType(value, "string") && babysitterSha.test(value);

function parseWake(value: unknown): BabysitterPassWake | undefined {
  if (
    !isRuntimeRecord(value) ||
    !hasRuntimeType(value.kind, "string") ||
    !hasRuntimeType(value.repository, "string") ||
    !/^[\w.-]+\/[\w.-]+$/.test(value.repository)
  )
    return undefined;
  if (value.kind === "checks" && validSha(value.headSha))
    return { kind: "checks", repository: value.repository, headSha: value.headSha };
  if (
    value.kind === "pull-request" &&
    hasRuntimeType(value.number, "number") &&
    Number.isSafeInteger(value.number) &&
    value.number > 0
  )
    return { kind: "pull-request", repository: value.repository, number: value.number };
  return undefined;
}

function parseWait(value: unknown): BabysitterPassWait | undefined {
  if (!isRuntimeRecord(value) || !hasRuntimeType(value.kind, "string")) return undefined;
  if (value.kind === "checks" && validSha(value.headSha))
    return { kind: "checks", headSha: value.headSha };
  if (value.kind === "external" && hasRuntimeType(value.reason, "string") && value.reason.trim()) {
    const wake = parseWake(value.wake);
    const wait = { kind: "external" as const, reason: value.reason.trim() };
    if (value.wake === undefined && value.requiresHuman === true) return { ...wait, requiresHuman: true };
    if (wake) Object.assign(wait, { wake });
    return wait;
  }
  return undefined;
}

/**
 * Provider output is an untrusted boundary. Keep the required disposition, but
 * normalize optional coordination fields so an invalid wait hint cannot discard
 * an otherwise useful park/retry result (older models frequently omit `kind`).
 */
export function createBabysitterPassResultSchema(
  report?: (diagnostic: BabysitterResultDiagnostic) => void,
) {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "vitehub.babysitter",
      validate(
        value: unknown,
      ): { value: BabysitterPassResult } | { issues: Array<{ message: string }> } {
        if (
          !isRuntimeRecord(value) ||
          (value.disposition !== "park" && value.disposition !== "retry")
        ) {
          return { issues: [{ message: "Expected a park/retry disposition." }] };
        }
        const text =
          hasRuntimeType(value.text, "string") && value.text.trim()
            ? value.text.trim()
            : "Babysitter pass completed.";
        const wait = parseWait(value.wait);
        if (value.wait !== undefined && !wait) report?.({ code: "invalid-wait", field: "wait" });
        if (
          wait?.kind === "external" &&
          isRuntimeRecord(value.wait) &&
          value.wait.wake !== undefined &&
          !wait.wake
        )
          report?.({ code: "invalid-wake", field: "wait.wake" });
        const manual = wait?.kind === "external" && wait.requiresHuman;
        if (isRuntimeRecord(value.wait) && value.wait.requiresHuman !== undefined && !manual)
          report?.({ code: "invalid-wait", field: "wait.requiresHuman" });
        const reviewedHead = !manual && validSha(value.reviewedHead) ? value.reviewedHead : undefined;
        if (value.reviewedHead !== undefined && !reviewedHead)
          report?.({ code: "invalid-reviewed-head", field: "reviewedHead" });
        const normalized: BabysitterPassResult = { disposition: value.disposition, text };
        if (wait) normalized.wait = wait;
        if (reviewedHead) normalized.reviewedHead = reviewedHead;
        if (isAutomatedReviewClass(value.automatedReview)) normalized.automatedReview = value.automatedReview;
        const counterpart = parseCounterpartRequest(value.counterpart);
        if (value.counterpart !== undefined && !counterpart) {
          report?.({ code: "invalid-counterpart", field: "counterpart" });
          delete normalized.reviewedHead;
        }
        if (counterpart) normalized.counterpart = counterpart;
        const codeReview = parseCodeReviewReport(value.codeReview);
        if (value.codeReview !== undefined && !codeReview) report?.({ code: "invalid-code-review", field: "codeReview" });
        if (codeReview) normalized.codeReview = codeReview;
        return { value: normalized };
      },
    },
  };
}
