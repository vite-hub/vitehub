import * as v from "valibot"

import { consoleAccessWrites } from "../../console/runtime/server/access.ts"
import { consoleState } from "../../console/internal.ts"
import { consoleOperationRequestBytes, defineConsoleOperation, legacyEvent, optionalCount, optionalText, record, text } from "../../console/runtime/server/operations.ts"

import type { AnyOperation } from "@vite-hub/internal/operations"
import type { ConsoleAgentRealtimeLoader } from "../../console/internal.ts"

const agentsInvoke = defineConsoleOperation({
  cli: { command: ["agent", "invoke"], positional: ["agent"] },
  description: "Start an Agent Invocation with a prompt.",
  input: v.strictObject({
    agent: v.pipe(text, v.minLength(1)),
    agentRoute: v.optional(v.literal("encoded")),
    attachments: v.optional(v.array(v.object({ id: text, name: text }))),
    files: v.optional(v.array(v.object({ filename: optionalText, url: text }))),
    invokerProfileId: optionalText,
    messages: v.optional(v.array(record)),
    prompt: text,
  }),
  kind: "write",
  http: { maxBytes: consoleOperationRequestBytes["agents.invoke"], status: 202 },
  mcp: { catalog: true },
  name: "agents.invoke",
  run: async ({ agent, agentRoute, ...body }, ctx) => (await import("./agent-invocations.post.ts")).default(legacyEvent(`agents/${agent}/invocations`, "POST", { agent, body, query: { agentRoute } }, ctx)),
  report: (_output, { agent }) => `Started an Invocation of the Agent ${agent}.`,
  section: "agents",
})

const agentsList = defineConsoleOperation({
  cli: { command: ["agent", "list"] },
  description: "List the Agents of the app.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "agents.list",
  run: async () => (await import("./agents.get.ts")).listConsoleAgents(),
  section: "agents",
})

const channelsReplay = defineConsoleOperation({
  description: "Replay one page of a Channel's history through its trigger, or describe its history query with describe: true.",
  input: v.strictObject({
    agent: v.pipe(text, v.minLength(1)),
    channel: v.pipe(text, v.minLength(1)),
    cursor: optionalText,
    describe: v.optional(v.boolean()),
    dryRun: v.optional(v.boolean()),
    force: v.optional(v.boolean()),
    label: v.optional(v.pipe(text, v.check(label => label.trim() !== "", "Use a label with text."), v.maxLength(512))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    query: v.optional(v.record(v.string(), v.union([text, v.array(text)]))),
  }),
  exclude: { mcp: "A replay runs the Channel trigger again. Run `vitehub channels replay` in a terminal." },
  kind: "write",
  name: "channels.replay",
  readOnlyWhen: input => input.describe === true,
  run: async (input, ctx) => (await import("./channel-replay.ts")).replayConsoleChannel(input, ctx),
  report: (_output, input) => input.describe ? `Described the history query of the Channel ${input.channel}.` : `Replayed one page of the history of the Channel ${input.channel}.`,
  section: "agents",
})

const invocationsCancel = defineConsoleOperation({
  description: "Ask a running Agent Invocation to stop.",
  exclude: { cli: "Run `vitehub agent invocations cancel`, which calls it." },
  input: v.strictObject({ id: v.pipe(text, v.minLength(1)) }),
  kind: "write",
  mcp: { catalog: true },
  name: "invocations.cancel",
  run: async ({ id }, ctx) => (await import("./invocation.get.ts")).default(legacyEvent("invocations", "POST", { body: { action: "cancel" }, id }, ctx)),
  report: (_output, { id }) => `Asked the Invocation ${id} to stop.`,
  section: "agents",
})

const invocationsUndo = defineConsoleOperation({
  description: "Ask the person's open page to put back one change an Agent made there. The page restores it only while the field still shows the Agent's value.",
  exclude: { cli: "Undo a page change from the Invocation in the Console Agents section." },
  input: v.strictObject({ change: v.pipe(text, v.minLength(1)), id: v.pipe(text, v.minLength(1)) }),
  kind: "write",
  mcp: { catalog: true },
  name: "invocations.undo",
  run: async (input, ctx) => (await import("./invocation-page-undo.ts")).undoConsolePageChange(input, ctx),
  report: (output, input) => output.ok ? `The page put back the change ${input.change}.` : `The page did not put back the change ${input.change}.`,
  section: "agents",
})

const invocationsCapabilities = defineConsoleOperation({
  description: "List the capabilities of an Agent Invocation setup.",
  exclude: { cli: "The Console page reads it to start an Invocation. Run `vitehub agent list` in a terminal." },
  input: v.strictObject({ agent: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "invocations.capabilities",
  run: async input => (await import("./invocation-capabilities.get.ts")).listConsoleInvocationCapabilities(input),
  section: "agents",
})

const invocationsDelete = defineConsoleOperation({
  description: "Delete one finished Agent Invocation.",
  exclude: { cli: "Delete an Invocation in the Console Agents section." },
  input: v.strictObject({ id: v.pipe(text, v.minLength(1)) }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "invocations.delete",
  run: async ({ id }, ctx) => (await import("./invocation.get.ts")).default(legacyEvent("invocations", "POST", { body: { action: "delete" }, id }, ctx)),
  report: (_output, { id }) => `Deleted the Invocation ${id}.`,
  section: "agents",
})

const invocationsGet = defineConsoleOperation({
  description: "Read one Agent Invocation with its observations.",
  exclude: { cli: "Run `vitehub agent invocations get`, which calls it." },
  input: v.strictObject({ id: v.pipe(text, v.minLength(1)), observationCount: optionalCount, observationCursor: optionalText, summaryCursor: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "invocations.get",
  run: async ({ id, ...query }, ctx) => (await import("./invocation.get.ts")).default(legacyEvent("invocations", "GET", { id, query }, ctx)),
  section: "agents",
})

const traceStatus = v.picklist(["pending", "running", "completed", "failed", "cancelled"])

const invocationsList = defineConsoleOperation({
  description: "List Agent Invocations, newest first.",
  exclude: { cli: "Run `vitehub agent invocations list`, which calls it." },
  input: v.strictObject({ agent: optionalText, capability: optionalText, cursor: optionalText, id: v.optional(v.array(text)), limit: optionalCount, status: v.optional(v.pipe(v.array(traceStatus), v.minLength(1), v.maxLength(5))), triggeredBy: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "invocations.list",
  run: async input => (await import("./invocations.get.ts")).listConsoleInvocations(input),
  section: "agents",
})

const invocationsWorkspace = defineConsoleOperation({
  description: "Read the Workspace files and history of one Agent Invocation.",
  exclude: { cli: "Open the Workspace of an Invocation in the Console Agents section." },
  input: v.strictObject({ cursor: optionalText, history: v.optional(v.boolean()), id: v.pipe(text, v.minLength(1)), path: optionalText, ref: optionalText, revision: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "invocations.workspace",
  run: async ({ id, history, ...query }, ctx) => (await import("./invocation-workspace.get.ts")).default(legacyEvent("invocation-workspace", "GET", { id, query: { ...query, history: history ? "1" : undefined } }, ctx)),
  section: "agents",
})

const searchQuery = defineConsoleOperation({
  cli: { positional: ["search"] },
  description: "Search the Agent Invocations of the Console.",
  input: v.strictObject({ cursor: optionalText, limit: optionalCount, search: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "search.query",
  run: async input => (await import("./search.ts")).searchConsoleInvocations(input),
  section: "agents",
})

const skillsInspect = defineConsoleOperation({
  description: "List pinned Skill revisions and bundled files for an Agent, or read one bundled text file.",
  input: v.strictObject({ agent: optionalText, path: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "skills.inspect",
  run: async (input, { app: { access } }) => (await import("./skills.get.ts")).inspectConsoleSkills(input, consoleAccessWrites(access, "skills")),
  section: "skills",
})

const skillsSelect = defineConsoleOperation({
  description: "Select a published Skill revision for new Workspaces of one Agent. Pass the current revision as expected.",
  input: v.strictObject({ agent: text, path: text, expected: text, revision: v.pipe(text, v.minLength(1)) }),
  kind: "write",
  mcp: { catalog: true },
  name: "skills.select",
  run: async input => (await import("./skills.get.ts")).selectConsoleSkill(input),
  report: (_output, input) => `Selected the revision ${input.revision} of ${input.path} for new Workspaces of the Agent ${input.agent}.`,
  section: "skills",
})

const statusGet = defineConsoleOperation({
  description: "Read the status of an Agent: its setup and what it can do.",
  exclude: { cli: "The Console Agents section shows it. Run `vitehub agent list` in a terminal." },
  input: v.strictObject({ agent: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "status.get",
  run: async (input, ctx) => (await import("./status.get.ts")).readConsoleStatus(legacyEvent("status", "GET", { query: input }, ctx)),
  section: "agents",
})

const invocationsUsage = defineConsoleOperation({
  cli: { command: ["agent", "usage"] },
  description: "Read token use and cost evidence of Agent Invocations. The app adds up its journal at request time.",
  input: v.strictObject({ agent: optionalText, cursor: optionalText, search: optionalText, status: optionalText, window: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "invocations.usage",
  run: async (input, ctx) => (await import("./invocations.usage.ts")).readConsoleUsage(legacyEvent("usage", "GET", { query: input }, ctx)),
  section: "usage",
})

const traceContent = v.optional(v.boolean())
const traceId = v.pipe(text, v.minLength(1))

const tracesGet = defineConsoleOperation({
  description: "Read one run with its summary line. With content, also the prompt and result that the trace content policy kept.",
  exclude: { cli: "Run `vitehub agent traces get`, which calls it." },
  input: v.strictObject({ content: traceContent, id: traceId }),
  kind: "read",
  mcp: { catalog: true },
  name: "traces.get",
  run: async input => (await import("./traces.ts")).getConsoleTrace(input),
  section: "agents",
})

const tracesImport = defineConsoleOperation({
  description: "Write the spans of one OTLP/JSON payload into the journal as runs.",
  exclude: { cli: "Run `vitehub agent traces import <file.jsonl>`, which reads the file and calls it.", mcp: "A trace file lives on the machine of the person who runs the CLI. Run `vitehub agent traces import` in a terminal." },
  http: { maxBytes: consoleOperationRequestBytes["traces.import"] },
  input: v.strictObject({ payload: record }),
  kind: "write",
  name: "traces.import",
  run: async input => (await import("./traces.ts")).importConsoleTraces(input),
  report: output => `Added ${output.addedSpans} spans and ${output.addedRuns} runs.`,
  section: "agents",
})

const tracesList = defineConsoleOperation({
  description: "List runs of this app and runs ingested over OTLP, newest first, each with one summary line.",
  exclude: { cli: "Run `vitehub agent traces list`, which calls it." },
  input: v.strictObject({ agent: optionalText, cursor: optionalText, limit: optionalCount, origin: v.optional(v.picklist(["native", "otlp"])), session: optionalText, status: v.optional(traceStatus) }),
  kind: "read",
  mcp: { catalog: true },
  name: "traces.list",
  run: async input => (await import("./traces.ts")).listConsoleTraces(input),
  section: "agents",
})

const tracesSpans = defineConsoleOperation({
  description: "List the spans of one run, oldest first: model calls, tool calls, approvals, and subagents with their parent, timing, and tokens.",
  exclude: { cli: "Run `vitehub agent traces spans`, which calls it." },
  input: v.strictObject({ content: traceContent, cursor: optionalText, id: traceId, kind: v.optional(v.picklist(["agent", "approval", "chat", "other", "tool"])), limit: optionalCount }),
  kind: "read",
  mcp: { catalog: true },
  name: "traces.spans",
  run: async input => (await import("./traces.ts")).listConsoleTraceSpans(input),
  section: "agents",
})

/** The Console operations of the Agents, Skills, Usage, and Channels sections. The Console registers them only when the app has Agents. */
export const agentConsoleOperations: readonly AnyOperation[] = [
  agentsInvoke,
  agentsList,
  channelsReplay,
  invocationsCancel,
  invocationsCapabilities,
  invocationsDelete,
  invocationsGet,
  invocationsList,
  invocationsUndo,
  invocationsUsage,
  invocationsWorkspace,
  searchQuery,
  skillsInspect,
  skillsSelect,
  statusGet,
  tracesGet,
  tracesImport,
  tracesList,
  tracesSpans,
]

/** Lets the Console ask an open page to undo a change. The generated Console app module installs it only when the app has Realtime. */
export function installConsoleAgentRealtime(load: ConsoleAgentRealtimeLoader): void {
  consoleState().agentRealtime = load
}
