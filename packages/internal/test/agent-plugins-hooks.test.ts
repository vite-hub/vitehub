import { existsSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { buildPluginHookInput, combinePluginHookContext, combinePreToolUse, combineStop, combineUserPromptSubmit, parsePluginHookOutput, parsePluginHooks, pluginHookEvents } from "../src/agent-plugins/index.ts"
import { fixturePlugins, fixturesRoot, officialSchemaAccepts, schemaId, specExamples } from "./agent-plugins/oracle.ts"

import type { PluginHookEvent, PluginHookResult } from "../src/agent-plugins/index.ts"

const $schema = schemaId("hooks", "1.1.0")
const handler = { command: "./hooks/run" }

function parse(document: unknown) {
  return parsePluginHooks(document, { manifestVersion: "1.1.0" })
}

function definition(event: PluginHookEvent, suffix: "Input" | "Output"): string {
  return `${event[0]!.toLowerCase()}${event.slice(1)}${suffix}`
}

function eventOf(heading: string): PluginHookEvent {
  return pluginHookEvents.find(event => heading.includes(`\`${event}\``))!
}

describe("hooks.json", () => {
  it.each<[name: string, handler: unknown, outcome: "valid" | "invalid" | "stricter"]>([
    ["plugin-relative command", handler, "valid"],
    ["bare command with each field", { command: "node", args: ["${PLUGIN_ROOT}/hook.mjs", ""], extensions: { "com.example.client": { setting: true } } }, "valid"],
    ["command path with a space", { command: "./hooks/run me" }, "valid"],
    ["no command", { args: [] }, "invalid"],
    ["empty command", { command: "" }, "invalid"],
    ["args that are not text", { ...handler, args: [1] }, "invalid"],
    ["unknown field", { ...handler, timeout: 5 }, "invalid"],
    ["field of an MCP server", { ...handler, env: {} }, "invalid"],
    ["extension namespace that is not an object", { ...handler, extensions: { a: [] } }, "invalid"],
    ["text in place of an object", "./hooks/run", "invalid"],
    ["shell command string", { command: "node hook.mjs" }, "stricter"],
    ["absolute command", { command: "/bin/sh" }, "stricter"],
    ["command with a placeholder", { command: "${PLUGIN_ROOT}/hooks/run" }, "stricter"],
    ["command that leaves the plugin root", { command: "./../run" }, "stricter"],
  ])("gives the verdict of the specification for a handler: %s", (_name, candidate, outcome) => {
    const { value, reports } = parse({ $schema, hooks: { Stop: [handler, candidate, handler] } })

    expect(officialSchemaAccepts("hooks", "1.1.0", candidate, "handler")).toBe(outcome !== "invalid")
    expect(value?.hooks.Stop).toHaveLength(outcome === "valid" ? 3 : 2)
    expect(reports.every(report => report.code === "hooks.handler-invalid" && report.path[2] === 1)).toBe(true)
    expect(reports.length > 0).toBe(outcome !== "valid")
  })

  it.each<[name: string, event: string, member: unknown]>([
    ["an unknown event", "SubagentStop", [handler]],
    ["an event name in another case", "stop", [handler]],
    ["an empty array", "Stop", []],
    ["an object in place of an array", "Stop", handler],
  ])("skips a member with %s and loads the other members", (_name, event, member) => {
    const document = { $schema, hooks: { SessionStart: [handler], [event]: member } }

    expect(officialSchemaAccepts("hooks", "1.1.0", document)).toBe(false)
    expect(parse(document)).toEqual({
      value: { specVersion: "1.1.0", hooks: { SessionStart: [handler] } },
      reports: [expect.objectContaining({ code: "hooks.member-invalid", path: ["hooks", event] })],
    })
  })

  it.each<[name: string, fields: Record<string, unknown>, valid: boolean]>([
    ["no hooks", { hooks: {} }, true],
    ["each event", { hooks: Object.fromEntries(pluginHookEvents.map(event => [event, [handler]])) }, true],
    ["no `hooks`", {}, false],
    ["`hooks` as an array", { hooks: [] }, false],
    ["an unknown top-level field", { hooks: {}, version: 1 }, false],
  ])("gives the same verdict as the official schema for a document with %s", (_name, fields, valid) => {
    const document = { $schema, ...fields }

    expect(officialSchemaAccepts("hooks", "1.1.0", document)).toBe(valid)
    expect(parse(document)).toEqual(valid ? { value: { specVersion: "1.1.0", hooks: fields.hooks }, reports: [] } : { value: undefined, reports: [expect.objectContaining({ code: "hooks.invalid" })] })
  })

  it.each<[name: string, document: unknown, version: "1.0.0" | "1.1.0", code: string]>([
    ["text", "hooks", "1.1.0", "hooks.invalid"],
    ["no `$schema`", { hooks: {} }, "1.1.0", "hooks.invalid"],
    ["a version that the client does not support", { $schema: "https://agent-plugins.org/schemas/1.2.0/hooks.schema.json", hooks: {} }, "1.1.0", "hooks.version-unsupported"],
    ["a version without hooks", { $schema: schemaId("hooks", "1.0.0"), hooks: {} }, "1.0.0", "hooks.version-unsupported"],
    ["another version than plugin.json", { $schema, hooks: {} }, "1.0.0", "hooks.version-mismatch"],
  ])("disables the component for %s", (_name, document, manifestVersion, code) => {
    expect(parsePluginHooks(document, { manifestVersion })).toEqual({ value: undefined, reports: [expect.objectContaining({ code })] })
  })

  it("loads the configuration examples of the specification", () => {
    const [document, extended] = specExamples.filter(example => example.heading === "7.3.1 Discovery and configuration")

    expect(officialSchemaAccepts("hooks", "1.1.0", document!.value)).toBe(true)
    expect(parse(document!.value)).toEqual({ value: { specVersion: "1.1.0", hooks: Object(document!.value).hooks }, reports: [] })
    expect(officialSchemaAccepts("hooks", "1.1.0", extended!.value, "handler")).toBe(true)
    expect(parse({ $schema, hooks: { PreToolUse: [extended!.value] } })).toEqual({ value: { specVersion: "1.1.0", hooks: { PreToolUse: [extended!.value] } }, reports: [] })
  })

  it("finds no hooks.json in the vendored fixtures, which target the format before hooks", () => {
    expect(fixturePlugins.filter(plugin => existsSync(join(fixturesRoot, plugin, "hooks.json")))).toEqual([])
  })
})

describe("hook event inputs", () => {
  const common = { session_id: "s", cwd: "/workspace" }
  const call = { ...common, tool_use_id: "t", tool_name: "Native", tool_input: null }
  const inputExamples = specExamples.filter(example => "hook_event_name" in Object(example.value))
  const profileExamples = specExamples.filter(example => example.heading.endsWith("tool profile"))
  const resultExamples = specExamples.filter(example => example.heading.endsWith(" result"))

  function profileOf(resultHeading: string) {
    return profileExamples.find(example => example.heading.toLowerCase().startsWith(resultHeading.replace(/ result$/, "").toLowerCase()))!.value
  }

  it("builds each input example of the specification", () => {
    expect(inputExamples.map(example => Object(example.value).hook_event_name)).toEqual(pluginHookEvents.toSorted((a, b) => inputExamples.findIndex(example => example.heading.includes(a)) - inputExamples.findIndex(example => example.heading.includes(b))))
    for (const { value } of inputExamples) {
      const { hook_event_name: event, ...fields } = Object(value)
      expect(officialSchemaAccepts("hooks", "1.1.0", value, definition(event, "Input"))).toBe(true)
      expect(buildPluginHookInput(event, fields)).toEqual({ value, reports: [] })
    }
  })

  it("keeps each tool profile example of the specification", () => {
    expect(profileExamples.map(example => Object(example.value).name)).toEqual(["mcp", "shell", "file.read", "file.modify", "web.fetch", "web.search"])
    for (const { value: tool_profile } of profileExamples) {
      const built = buildPluginHookInput("PreToolUse", { ...call, tool_profile } as never)
      expect(built).toEqual({ value: { hook_event_name: "PreToolUse", ...call, tool_profile }, reports: [] })
      expect(officialSchemaAccepts("hooks", "1.1.0", built.value, "preToolUseInput")).toBe(true)
    }
  })

  it("keeps each tool result example of the specification", () => {
    expect(resultExamples.map(example => example.heading)).toEqual(["File read result", "File read result", "File modification result", "Web fetch result", "Web search result"])
    for (const { heading, value: result } of resultExamples) {
      const tool_profile = { ...Object(profileOf(heading)), result }
      const built = buildPluginHookInput("PostToolUse", { ...call, tool_result: "native", tool_profile } as never)
      expect(built).toEqual({ value: { hook_event_name: "PostToolUse", ...call, tool_result: "native", tool_profile }, reports: [] })
      expect(officialSchemaAccepts("hooks", "1.1.0", built.value, "postToolUseInput")).toBe(true)
    }
  })

  it.each<[name: string, event: "PreToolUse" | "PostToolUse", profile: unknown, outcome: "kept" | "omitted" | "stricter"]>([
    ["MCP call without arguments", "PreToolUse", { name: "mcp", input: { name: "t", arguments: {} } }, "kept"],
    ["MCP result", "PostToolUse", { name: "mcp", input: { name: "t", arguments: {} }, result: { content: [], isError: true } }, "kept"],
    ["shell result with a nonzero exit code", "PostToolUse", { name: "shell", input: { command: "false" }, result: { output: "", exit_code: 1 } }, "kept"],
    ["binary file content", "PostToolUse", { name: "file.read", input: { path: "/a.png" }, result: { content: [{ type: "binary", media_type: "image/png", data: "aGk=" }] } }, "kept"],
    ["file modification error", "PostToolUse", { name: "file.modify", input: { operations: [{ kind: "move", from: "/a", to: "/b" }] }, result: { error: "no match" } }, "kept"],
    ["search without sources", "PostToolUse", { name: "web.search", input: { queries: ["a", "a"] }, result: { items: [] } }, "kept"],
    ["Windows path", "PreToolUse", { name: "file.read", input: { path: "C:\\work\\a.txt" } }, "kept"],
    ["unknown profile name", "PreToolUse", { name: "browser", input: {} }, "omitted"],
    ["profile with an unknown field", "PreToolUse", { name: "shell", input: { command: "ls" }, shell: "bash" }, "omitted"],
    ["shell input with an unknown field", "PreToolUse", { name: "shell", input: { command: "ls", cwd: "/" } }, "omitted"],
    ["pending profile with a result", "PreToolUse", { name: "shell", input: { command: "ls" }, result: { output: "", exit_code: 0 } }, "omitted"],
    ["completed profile without a result", "PostToolUse", { name: "shell", input: { command: "ls" } }, "omitted"],
    ["shell result without an exit code", "PostToolUse", { name: "shell", input: { command: "ls" }, result: { output: "" } }, "omitted"],
    ["exit code that is not an integer", "PostToolUse", { name: "shell", input: { command: "ls" }, result: { output: "", exit_code: 0.5 } }, "omitted"],
    ["MCP call with an array of arguments", "PreToolUse", { name: "mcp", input: { name: "t", arguments: [] } }, "omitted"],
    ["file modification without operations", "PreToolUse", { name: "file.modify", input: { operations: [] } }, "omitted"],
    ["move operation with a path", "PreToolUse", { name: "file.modify", input: { operations: [{ kind: "move", path: "/a" }] } }, "omitted"],
    ["unknown operation kind", "PreToolUse", { name: "file.modify", input: { operations: [{ kind: "chmod", path: "/a" }] } }, "omitted"],
    ["search without queries", "PreToolUse", { name: "web.search", input: { queries: [] } }, "omitted"],
    ["file modification result that is not empty", "PostToolUse", { name: "file.modify", input: { operations: [{ kind: "write", path: "/a" }] }, result: { ok: true } }, "omitted"],
    ["status code 600", "PostToolUse", { name: "web.fetch", input: { url: "https://example.com" }, result: { status_code: 600, content: [] } }, "omitted"],
    ["binary content in a fetch result", "PostToolUse", { name: "web.fetch", input: { url: "https://example.com" }, result: { status_code: 200, content: [{ type: "binary", media_type: "a/b", data: "" }] } }, "omitted"],
    ["search item without a title", "PostToolUse", { name: "web.search", input: { queries: ["a"] }, result: { items: [{ url: "https://example.com" }] } }, "omitted"],
    ["relative file path", "PreToolUse", { name: "file.read", input: { path: "src/a.ts" } }, "stricter"],
    ["relative move target", "PreToolUse", { name: "file.modify", input: { operations: [{ kind: "move", from: "/a", to: "b" }] } }, "stricter"],
    ["fetch of a URL with another scheme", "PreToolUse", { name: "web.fetch", input: { url: "file:///etc/passwd" } }, "stricter"],
    ["binary data that is not base64", "PostToolUse", { name: "file.read", input: { path: "/a" }, result: { content: [{ type: "binary", media_type: "a/b", data: "not base64!" }] } }, "stricter"],
  ])("gives the verdict of the specification for a tool profile: %s", (_name, event, tool_profile, outcome) => {
    const fields = event === "PreToolUse" ? call : { ...call, tool_result: {} }
    const { value, reports } = buildPluginHookInput(event, { ...fields, tool_profile } as never)

    expect(officialSchemaAccepts("hooks", "1.1.0", { hook_event_name: event, ...fields, tool_profile }, definition(event, "Input"))).toBe(outcome !== "omitted")
    expect(value).toEqual({ hook_event_name: event, ...fields, ...(outcome === "kept" ? { tool_profile } : {}) })
    expect(reports.map(report => report.code)).toEqual(outcome === "kept" ? [] : expect.arrayContaining(["hooks.profile-omitted"]))
    expect(officialSchemaAccepts("hooks", "1.1.0", value, definition(event, "Input"))).toBe(true)
  })

  it.each<[name: string, event: PluginHookEvent, fields: Record<string, unknown>, outcome: "valid" | "invalid" | "stricter"]>([
    ["empty prompt", "UserPromptSubmit", { ...common, prompt: "" }, "valid"],
    ["native tool input of each JSON type", "PreToolUse", { ...call, tool_input: [1, "a", null, { b: false }] }, "valid"],
    ["continuation", "Stop", { ...common, continuation_active: true }, "valid"],
    ["empty session identifier", "SessionStart", { ...common, session_id: "" }, "invalid"],
    ["no prompt", "UserPromptSubmit", common, "invalid"],
    ["field of another event", "SessionStart", { ...common, prompt: "a" }, "invalid"],
    ["client-specific field", "Stop", { ...common, continuation_active: false, transcript_path: "/t" }, "invalid"],
    ["no tool input", "PreToolUse", { ...common, tool_use_id: "t", tool_name: "Native" }, "invalid"],
    ["no tool result", "PostToolUse", call, "invalid"],
    ["empty tool name", "PreToolUse", { ...call, tool_name: "" }, "invalid"],
    ["continuation flag that is not a boolean", "Stop", { ...common, continuation_active: "no" }, "invalid"],
    ["relative cwd", "SessionStart", { ...common, cwd: "workspace" }, "stricter"],
  ])("gives the verdict of the specification for an input: %s", (_name, event, fields, outcome) => {
    const { value, reports } = buildPluginHookInput(event, fields as never)

    expect(officialSchemaAccepts("hooks", "1.1.0", { hook_event_name: event, ...fields }, definition(event, "Input"))).toBe(outcome !== "invalid")
    expect(value).toEqual(outcome === "valid" ? { hook_event_name: event, ...fields } : undefined)
    expect(reports.map(report => report.code)).toEqual(outcome === "valid" ? [] : expect.arrayContaining(["hooks.input-invalid"]))
  })
})

describe("hook handler output", () => {
  const outputExamples = specExamples.filter(example => /^7\.3\.[4-8]/.test(example.heading) && !("hook_event_name" in Object(example.value)))

  it("reads each output example of the specification", () => {
    expect(outputExamples).toHaveLength(7)
    for (const { heading, value } of outputExamples) {
      expect(officialSchemaAccepts("hooks", "1.1.0", value, definition(eventOf(heading), "Output"))).toBe(true)
      expect(parsePluginHookOutput(eventOf(heading), `\n ${JSON.stringify(value)}\r\n\t`)).toEqual({ kind: "output", output: value })
    }
  })

  it.each(pluginHookEvents)("reads no bytes and JSON whitespace as no opinion for %s", (event) => {
    expect(parsePluginHookOutput(event, "")).toEqual({ kind: "none" })
    expect(parsePluginHookOutput(event, " \t\r\n\n")).toEqual({ kind: "none" })
  })

  it.each(pluginHookEvents)("rejects `{}` and each other output that is not one JSON object for %s", (event) => {
    expect(officialSchemaAccepts("hooks", "1.1.0", {}, definition(event, "Output"))).toBe(false)
    for (const stdout of ["{}", "null", "true", "[]", "\"allow\"", "ok", "{\"decision\":", "\u00A0", "\uFEFF", "{\"additional_context\":\"a\"}{\"additional_context\":\"b\"}", "{\"additional_context\":\"a\"}\nlog line"]) {
      expect(parsePluginHookOutput(event, stdout)).toEqual({ kind: "failed", reports: expect.arrayContaining([expect.objectContaining({ code: "hooks.output-invalid" })]) })
    }
  })

  it.each<[name: string, event: PluginHookEvent, output: Record<string, unknown>, valid: boolean]>([
    ["session context", "SessionStart", { additional_context: "a" }, true],
    ["empty context", "SessionStart", { additional_context: "" }, false],
    ["decision from a session start", "SessionStart", { decision: "deny", reason: "r" }, false],
    ["context with an unknown field", "PostToolUse", { additional_context: "a", decision: "block" }, false],
    ["prompt denial", "UserPromptSubmit", { decision: "deny", reason: "r" }, true],
    ["prompt denial with context", "UserPromptSubmit", { decision: "deny", reason: "r", additional_context: "a" }, false],
    ["prompt allow", "UserPromptSubmit", { decision: "allow" }, false],
    ["denial without a reason", "UserPromptSubmit", { decision: "deny" }, false],
    ["tool allow", "PreToolUse", { decision: "allow" }, true],
    ["tool allow with a reason", "PreToolUse", { decision: "allow", reason: "r" }, false],
    ["tool denial with an empty reason", "PreToolUse", { decision: "deny", reason: "" }, false],
    ["tool ask", "PreToolUse", { decision: "ask" }, false],
    ["context before a tool call", "PreToolUse", { additional_context: "a" }, false],
    ["rewritten tool input", "PreToolUse", { decision: "allow", tool_input: {} }, false],
    ["continuation", "Stop", { decision: "continue", reason: "r" }, true],
    ["continuation without a reason", "Stop", { decision: "continue" }, false],
    ["stop block", "Stop", { decision: "block", reason: "r" }, false],
  ])("gives the same verdict as the official schema for %s", (_name, event, output, valid) => {
    expect(officialSchemaAccepts("hooks", "1.1.0", output, definition(event, "Output"))).toBe(valid)
    expect(parsePluginHookOutput(event, JSON.stringify(output)).kind).toBe(valid ? "output" : "failed")
  })
})

describe("hook result combination", () => {
  const none = { kind: "none" } as const
  const failed = { kind: "failed", reports: [] } as const

  function output<TEvent extends PluginHookEvent>(event: TEvent, value: unknown): PluginHookResult<TEvent> {
    return parsePluginHookOutput(event, JSON.stringify(value))
  }

  it("collects each context of SessionStart and PostToolUse, and none from a failed handler", () => {
    expect(combinePluginHookContext([output("SessionStart", { additional_context: "a" }), failed, none, output("PostToolUse", { additional_context: "b" })])).toEqual(["a", "b"])
    expect(combinePluginHookContext([failed, none])).toEqual([])
  })

  it("denies a prompt when a handler denied, and discards the context of the other handlers", () => {
    const context = output("UserPromptSubmit", { additional_context: "a" })
    const deny = (reason: string) => output("UserPromptSubmit", { decision: "deny", reason })

    expect(combineUserPromptSubmit([context, none, failed, output("UserPromptSubmit", { additional_context: "b" })])).toEqual({ decision: "proceed", additionalContext: ["a", "b"] })
    expect(combineUserPromptSubmit([context, deny("r1"), failed, deny("r2")])).toEqual({ decision: "deny", cause: "handler", reasons: ["r1", "r2"] })
    expect(combineUserPromptSubmit([])).toEqual({ decision: "proceed", additionalContext: [] })
  })

  it("denies a prompt for a failed handler only when the client asks for it", () => {
    const context = output("UserPromptSubmit", { additional_context: "a" })

    expect(combineUserPromptSubmit([context, failed])).toEqual({ decision: "proceed", additionalContext: ["a"] })
    expect(combineUserPromptSubmit([context, failed], { denyOnFailure: true })).toEqual({ decision: "deny", cause: "failure", reasons: [] })
    expect(combineUserPromptSubmit([context, none], { denyOnFailure: true })).toEqual({ decision: "proceed", additionalContext: ["a"] })
    expect(combineUserPromptSubmit([failed, output("UserPromptSubmit", { decision: "deny", reason: "r" })], { denyOnFailure: true })).toEqual({ decision: "deny", cause: "handler", reasons: ["r"] })
  })

  it("puts deny before allow and allow before no opinion for a tool call", () => {
    const allow = output("PreToolUse", { decision: "allow" })
    const deny = output("PreToolUse", { decision: "deny", reason: "r" })

    expect(combinePreToolUse([allow, deny, allow, none, failed])).toEqual({ decision: "deny", cause: "handler", reasons: ["r"] })
    expect(combinePreToolUse([none, allow, failed])).toEqual({ decision: "allow" })
    expect(combinePreToolUse([none, failed])).toEqual({ decision: "none" })
    expect(combinePreToolUse([])).toEqual({ decision: "none" })
    expect(combinePreToolUse([allow, failed], { denyOnFailure: true })).toEqual({ decision: "deny", cause: "failure", reasons: [] })
    expect(combinePreToolUse([output("PreToolUse", {})])).toEqual({ decision: "none" })
  })

  it("asks for one continuation with each reason, and for none after only failures", () => {
    const proceed = (reason: string) => output("Stop", { decision: "continue", reason })

    expect(combineStop([proceed("a"), none, failed, proceed("b")])).toEqual({ decision: "continue", reasons: ["a", "b"] })
    expect(combineStop([none, failed])).toEqual({ decision: "none" })
  })
})
