/*
 * Hook event inputs, handler outputs and result combination (Agent Plugins specification 1.1.0, sections 7.3.3 to
 * 7.3.8).
 *
 * `buildPluginHookInput` makes the one JSON object that a client writes to the standard input of a handler. An invalid
 * `tool_profile` is reported and omitted, because a profile is optional. Each other invalid field gives no value.
 * `parsePluginHookOutput` reads the standard output of a handler that exited with status 0. The `combine` functions
 * apply the precedence of each event to the results of all handlers. A handler that failed gives no decision and no
 * context. This module starts no process.
 */
import * as v from "valibot"

import { isPlainRecord } from "../object.ts"
import { isAbsoluteHostPath } from "./lexical.ts"
import { issueReports, jsonObjectSchema, ownSchema, parsePluginJson } from "./shared.ts"

import type { PluginHookEvent } from "./hooks.ts"
import type { PluginParseResult, PluginReport } from "./shared.ts"

const nonEmpty = v.pipe(v.string(), v.minLength(1))
const absolutePath = v.pipe(v.string(), v.check(isAbsoluteHostPath, "Expected an absolute path."))
const present = v.custom<unknown>(value => value !== undefined, "Expected a JSON value.")

const textContent = v.strictObject({ type: v.literal("text"), text: v.string() })
const binaryContent = v.strictObject({ type: v.literal("binary"), media_type: nonEmpty, data: v.pipe(v.string(), v.base64()) })
const toolError = v.strictObject({ error: v.string() })

const profiles = {
  "mcp": {
    input: v.strictObject({ name: v.string(), arguments: jsonObjectSchema }),
    result: jsonObjectSchema,
  },
  "shell": {
    input: v.strictObject({ command: v.string() }),
    result: v.strictObject({ output: v.string(), exit_code: v.pipe(v.number(), v.integer()) }),
  },
  "file.read": {
    input: v.strictObject({ path: absolutePath }),
    result: v.union([v.strictObject({ content: v.array(v.variant("type", [textContent, binaryContent])) }), toolError]),
  },
  "file.modify": {
    input: v.strictObject({
      operations: v.pipe(v.array(v.variant("kind", [
        v.strictObject({ kind: v.picklist(["edit", "write", "delete"]), path: absolutePath }),
        v.strictObject({ kind: v.literal("move"), from: absolutePath, to: absolutePath }),
      ])), v.minLength(1)),
    }),
    result: v.union([v.strictObject({}), toolError]),
  },
  "web.fetch": {
    input: v.strictObject({ url: v.pipe(v.string(), v.check(url => /^https?:\/\//i.test(url) && URL.canParse(url), "Expected an absolute HTTP or HTTPS URL.")) }),
    result: v.strictObject({ status_code: v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(599)), content: v.array(textContent) }),
  },
  "web.search": {
    input: v.strictObject({ queries: v.pipe(v.array(v.string()), v.minLength(1)) }),
    result: v.union([v.strictObject({ items: v.array(v.strictObject({ url: nonEmpty, title: v.string(), snippet: v.optional(v.string()) })) }), toolError]),
  },
}

function pendingProfile<const TName extends keyof typeof profiles>(name: TName) {
  return v.strictObject({ name: v.literal(name), input: profiles[name].input })
}

function completedProfile<const TName extends keyof typeof profiles>(name: TName) {
  return v.strictObject({ name: v.literal(name), input: profiles[name].input, result: profiles[name].result })
}

const profileSchemas = {
  PreToolUse: v.variant("name", [pendingProfile("mcp"), pendingProfile("shell"), pendingProfile("file.read"), pendingProfile("file.modify"), pendingProfile("web.fetch"), pendingProfile("web.search")]),
  PostToolUse: v.variant("name", [completedProfile("mcp"), completedProfile("shell"), completedProfile("file.read"), completedProfile("file.modify"), completedProfile("web.fetch"), completedProfile("web.search")]),
}

const common = { session_id: nonEmpty, cwd: absolutePath }
const toolCall = { ...common, tool_use_id: nonEmpty, tool_name: nonEmpty, tool_input: present }

const inputSchemas = {
  SessionStart: v.strictObject({ hook_event_name: v.literal("SessionStart"), ...common }),
  UserPromptSubmit: v.strictObject({ hook_event_name: v.literal("UserPromptSubmit"), ...common, prompt: v.string() }),
  PreToolUse: v.strictObject({ hook_event_name: v.literal("PreToolUse"), ...toolCall, tool_profile: v.optional(profileSchemas.PreToolUse) }),
  PostToolUse: v.strictObject({ hook_event_name: v.literal("PostToolUse"), ...toolCall, tool_result: present, tool_profile: v.optional(profileSchemas.PostToolUse) }),
  Stop: v.strictObject({ hook_event_name: v.literal("Stop"), ...common, continuation_active: v.boolean() }),
}

const validatedInputSchemas = {
  SessionStart: inputSchemas.SessionStart,
  UserPromptSubmit: inputSchemas.UserPromptSubmit,
  PreToolUse: v.strictObject({ hook_event_name: v.literal("PreToolUse"), ...toolCall, tool_profile: v.optional(v.unknown()) }),
  PostToolUse: v.strictObject({ hook_event_name: v.literal("PostToolUse"), ...toolCall, tool_result: present, tool_profile: v.optional(v.unknown()) }),
  Stop: inputSchemas.Stop,
}

const context = v.strictObject({ additional_context: nonEmpty })
const deny = v.strictObject({ decision: v.literal("deny"), reason: nonEmpty })

const outputSchemas = {
  SessionStart: context,
  UserPromptSubmit: v.union([context, deny]),
  PreToolUse: v.union([v.strictObject({ decision: v.literal("allow") }), deny]),
  PostToolUse: context,
  Stop: v.strictObject({ decision: v.literal("continue"), reason: nonEmpty }),
}

/** The JSON object that a handler of one event receives on standard input. */
export type PluginHookInput<TEvent extends PluginHookEvent = PluginHookEvent> = v.InferOutput<(typeof inputSchemas)[TEvent]>

/** The portable view of a pending tool call. */
export type PluginToolProfile = v.InferOutput<typeof profileSchemas.PreToolUse>

/** The portable view of a completed tool call and its result. */
export type PluginToolResultProfile = v.InferOutput<typeof profileSchemas.PostToolUse>

/** The JSON object that a handler of one event can write to standard output. */
export type PluginHookOutput<TEvent extends PluginHookEvent = PluginHookEvent> = v.InferOutput<(typeof outputSchemas)[TEvent]>

/**
 * Make the input of one hook event from the fields that the event adds to `hook_event_name`. The result has only the
 * fields that the specification defines, so it is safe to serialize with `JSON.stringify`.
 */
export function buildPluginHookInput<TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name">): PluginParseResult<PluginHookInput<TEvent>> {
  const input: Record<string, unknown> = { ...fields, hook_event_name: event }
  const reports: PluginReport[] = []
  const profileSchema = event === "PreToolUse" ? profileSchemas.PreToolUse : event === "PostToolUse" ? profileSchemas.PostToolUse : undefined
  if (profileSchema && input.tool_profile !== undefined) {
    const profile = v.safeParse(profileSchema, input.tool_profile)
    if (!profile.success) {
      reports.push(...issueReports("hooks.profile-omitted", profile.issues, ["tool_profile"]))
      delete input.tool_profile
    }
    else {
      input.tool_profile = profile.output
    }
  }
  // SAFETY: `tool_profile` was validated above when present, and `validatedInputSchemas[event]` checks the rest of `PluginHookInput<TEvent>`.
  const result = v.safeParse(ownSchema(validatedInputSchemas, event) as v.GenericSchema<unknown, PluginHookInput<TEvent>>, input)
  if (!result.success) return { value: undefined, reports: [...reports, ...issueReports("hooks.input-invalid", result.issues)] }
  return { value: result.output, reports }
}

/** What one handler invocation gave: no opinion, one valid output, or a failure with its reports. */
export type PluginHookResult<TEvent extends PluginHookEvent = PluginHookEvent>
  = | { kind: "none" }
    | { kind: "output", output: PluginHookOutput<TEvent> }
    | { kind: "failed", reports: PluginReport[] }

/** Validate a parsed handler output value against the output schema of `event`. */
export function parsePluginHookOutputValue<TEvent extends PluginHookEvent>(event: TEvent, value: unknown): PluginHookResult<TEvent> {
  if (!isPlainRecord(value)) return { kind: "failed", reports: [{ code: "hooks.output-invalid", message: "Expected a JSON object.", path: [] }] }
  // SAFETY: `outputSchemas[event]` is the schema whose output is `PluginHookOutput<TEvent>`; TypeScript cannot index the map with a type parameter.
  const result = v.safeParse(ownSchema(outputSchemas, event) as v.GenericSchema<unknown, PluginHookOutput<TEvent>>, value)
  return result.success ? { kind: "output", output: result.output } : { kind: "failed", reports: issueReports("hooks.output-invalid", result.issues) }
}

/**
 * Read the standard output of a handler that exited with status 0. No text or only JSON whitespace is no opinion.
 * Other text must be exactly one JSON object that matches the output schema of the event, so `{}` is a failure.
 */
export function parsePluginHookOutput<TEvent extends PluginHookEvent>(event: TEvent, stdout: string): PluginHookResult<TEvent> {
  if (/^[ \t\n\r]*$/.test(stdout)) return { kind: "none" }
  const json = parsePluginJson("hooks", stdout)
  if (json.reports.length > 0) return { kind: "failed", reports: [{ code: "hooks.output-invalid", message: json.reports[0]!.message, path: [] }] }
  return parsePluginHookOutputValue(event, json.value)
}

function outputs<TEvent extends PluginHookEvent>(results: readonly PluginHookResult<TEvent>[]): PluginHookOutput<TEvent>[] {
  return results.flatMap(result => result.kind === "output" ? [result.output] : [])
}

function contexts(results: readonly PluginHookResult<"UserPromptSubmit">[]): string[] {
  return outputs(results).flatMap(output => "additional_context" in output ? [output.additional_context] : [])
}

function denialReasons(results: readonly PluginHookResult<"UserPromptSubmit" | "PreToolUse">[]): string[] {
  return outputs(results).flatMap(output => "decision" in output && output.decision === "deny" ? [output.reason] : [])
}

/** A denial. `reasons` has the reason of each handler that denied. It is empty when the cause is a failed handler. */
export interface PluginHookDenial {
  decision: "deny"
  cause: "handler" | "failure"
  reasons: string[]
}

export interface PluginHookFailurePolicy {
  /** Deny when a handler failed and no handler denied. The specification permits this and does not require it. */
  denyOnFailure?: boolean
}

function denial(results: readonly PluginHookResult<"UserPromptSubmit" | "PreToolUse">[], policy: PluginHookFailurePolicy): PluginHookDenial | undefined {
  const reasons = denialReasons(results)
  if (reasons.length > 0) return { decision: "deny", cause: "handler", reasons }
  if (policy.denyOnFailure && results.some(result => result.kind === "failed")) return { decision: "deny", cause: "failure", reasons: [] }
}

/** The context that the handlers of `SessionStart` or `PostToolUse` add. A failed handler adds none. */
export function combinePluginHookContext(results: readonly PluginHookResult<"SessionStart" | "PostToolUse">[]): string[] {
  return contexts(results)
}

/** Deny when a handler denied. A denied request gets no context. Otherwise the request proceeds with all context. */
export function combineUserPromptSubmit(results: readonly PluginHookResult<"UserPromptSubmit">[], policy: PluginHookFailurePolicy = {}): PluginHookDenial | { decision: "proceed", additionalContext: string[] } {
  return denial(results, policy) ?? { decision: "proceed", additionalContext: contexts(results) }
}

/** Deny when a handler denied, else allow when a handler allowed, else no opinion. */
export function combinePreToolUse(results: readonly PluginHookResult<"PreToolUse">[], policy: PluginHookFailurePolicy = {}): PluginHookDenial | { decision: "allow" | "none" } {
  return denial(results, policy) ?? { decision: outputs(results).some(output => output.decision === "allow") ? "allow" : "none" }
}

/** One continuation with the reason of each handler that asked for it, or no opinion. */
export function combineStop(results: readonly PluginHookResult<"Stop">[]): { decision: "continue", reasons: string[] } | { decision: "none" } {
  const reasons = outputs(results).map(output => output.reason)
  return reasons.length > 0 ? { decision: "continue", reasons } : { decision: "none" }
}
