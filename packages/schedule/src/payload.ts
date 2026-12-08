import { standardResultIssues } from "@vite-hub/internal/standard-schema"

import { startedScheduleErrors } from "./started-errors.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { Result } from "@vite-hub/runtime"
import type { StartedScheduleErrorCode } from "./started-errors.ts"
import type { ScheduleDefinition } from "./types.ts"

function issueText(issue: unknown): string {
  if (typeof issue !== "object" || issue === null) return String(issue)
  const message = "message" in issue && typeof issue.message === "string" ? issue.message : "invalid value"
  const path = "path" in issue && Array.isArray(issue.path) ? issue.path.map(part => typeof part === "object" && part !== null && "key" in part ? String(part.key) : String(part)).join(".") : ""
  return path ? `${path}: ${message}` : message
}

/** Checks `payload` with the `schema` of the Definition and returns the schema output. Without `schema` it returns `payload`. */
export async function checkSchedulePayload(name: string, definition: ScheduleDefinition, payload: unknown): Promise<Result<unknown, StartedScheduleErrorCode>> {
  if (!definition.schema) return [undefined, payload]
  let result: StandardSchemaV1.Result<unknown>
  try {
    result = await definition.schema["~standard"].validate(payload)
  }
  catch (cause) {
    return [startedScheduleErrors.SCHEDULE_PAYLOAD_INVALID({ cause, name, problem: cause instanceof Error ? cause.message : String(cause) }), undefined]
  }
  const issues = standardResultIssues(result)
  if (issues) return [startedScheduleErrors.SCHEDULE_PAYLOAD_INVALID({ name, problem: issues.map(issueText).join("; ") }), undefined]
  return [undefined, "value" in result ? result.value : undefined]
}
