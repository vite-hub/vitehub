import { readFileSync } from "node:fs"

import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import type { ViteHubDefinitionField, ViteHubDefinitionSummary } from "@vite-hub/internal/inspect"
import type { ESTree, parseSync } from "vite"
import type { DiscoveredRealtimeDefinition } from "./types.ts"

export { inspectRealtimeBus } from "./bus-status.ts"
export type {
  InspectRealtimeBusOptions,
  RealtimeBusConnectionStatus,
  RealtimeBusDriver,
  RealtimeBusScope,
  RealtimeBusSource,
  RealtimeBusStatus,
} from "./bus-status.ts"

export type RealtimeInspectionDriver = "auto" | "cloudflare" | "memory" | "node" | "postgres" | "redis" | "unsupported"

const driverLabels: Record<RealtimeInspectionDriver, string> = {
  auto: "auto: Cloudflare Durable Objects on Cloudflare, memory in development, shared rooms on a Node server, build error elsewhere",
  cloudflare: "cloudflare: one Durable Object per document, Yjs state in SQLite",
  memory: "memory: one Node process, rooms lost on restart",
  node: "auto on Node: picked when the server starts. Redis with REDIS_URL, else Postgres on the Default Database or REALTIME_POSTGRES_URL, else memory in one process",
  postgres: "postgres: a room in each Node instance, shared through Postgres LISTEN/NOTIFY on the Default Database or REALTIME_POSTGRES_URL",
  redis: "redis: a room in each Node instance, shared through Redis pub/sub (REDIS_URL)",
  unsupported: "none: this host has no Realtime driver",
}

function propertyName(property: ESTree.ObjectProperty | ESTree.ObjectMethodProperty): string | undefined {
  const key = property.key
  if (!property.computed && key.type === "Identifier") return key.name
  if (key.type === "Literal") return String(key.value)
  if (key.type === "TemplateLiteral" && key.expressions.length === 0) return key.quasis[0]?.value.cooked ?? undefined
}

function findDefinitionObject(program: ESTree.Program): ESTree.ObjectExpression | undefined {
  for (const statement of program.body) {
    if (statement.type !== "ExportDefaultDeclaration") continue
    let node: ESTree.Node = statement.declaration
    if (node.type === "CallExpression" && node.arguments[0]?.type === "ObjectExpression") node = node.arguments[0]
    if (node.type === "ObjectExpression") return node
  }
}

function properties(object: ESTree.ObjectExpression): Map<string, ESTree.Node> {
  const values = new Map<string, ESTree.Node>()
  for (const property of object.properties) {
    if (property.type !== "Property") continue
    const name = propertyName(property)
    if (name !== undefined) values.set(name, property.value)
  }
  return values
}

const unresolved = Symbol("unresolved property")

function effectiveProperty(object: ESTree.ObjectExpression, name: string): ESTree.Node | typeof unresolved | undefined {
  for (const property of object.properties.toReversed()) {
    if (property.type === "SpreadElement") {
      if (property.argument.type === "Literal") continue
      if (property.argument.type !== "ObjectExpression") return unresolved
      const value = effectiveProperty(property.argument, name)
      if (value !== undefined) return value
    }
    else {
      const key = propertyName(property)
      if (key === undefined) return unresolved
      if (key === name) return property.kind === "init" ? property.value : unresolved
    }
  }
}

function literal(node: ESTree.Node | undefined): unknown {
  return node?.type === "Literal" ? node.value : undefined
}

function calleeName(node: ESTree.Node): string | undefined {
  if (node.type !== "CallExpression") return
  if (node.callee.type === "Identifier") return node.callee.name
  if (node.callee.type === "MemberExpression" && node.callee.property.type === "Identifier") return node.callee.property.name
}

function describeDocument(node: ESTree.Node | undefined): string {
  if (!node) return "missing"
  if (node.type === "ObjectExpression") {
    const values = properties(node)
    const workspace = literal(values.get("workspace"))
    if (typeof workspace === "string") return `Workspace ${JSON.stringify(workspace)} (Markdown file per path)`
    if (values.get("workspace")?.type === "ObjectExpression") return "inline Workspace with the name of this definition (Markdown file per path)"
    if (values.has("load") && values.has("save")) return "custom adapter (inline load/save)"
  }
  const callee = calleeName(node)
  if (callee === "workspaceDocument") {
    const argument = node.type === "CallExpression" ? node.arguments[0] : undefined
    const name = argument && argument.type !== "SpreadElement" ? literal(argument) : undefined
    return typeof name === "string" ? `Workspace ${JSON.stringify(name)} (Markdown file per path)` : "Workspace (dynamic name)"
  }
  if (callee) return `custom adapter (${callee}())`
  if (node.type === "Identifier") return `custom adapter (${node.name})`
  return "custom adapter"
}

function describePersistence(node: ESTree.Node | undefined): string {
  if (literal(node) === false) return "explicit saves only"
  let debounce = String(2_000)
  let maxWait = String(10_000)
  if (node?.type === "ObjectExpression") {
    const values = properties(node)
    if (values.has("debounce")) debounce = String(literal(values.get("debounce")) ?? "dynamic")
    if (values.has("maxWait")) maxWait = String(literal(values.get("maxWait")) ?? "dynamic")
  }
  else if (node) return "dynamic"
  return `idle save after ${debounce} ms (at most ${maxWait} ms) and when the last client leaves`
}

function describeRealtimeDefinitionSource(parse: typeof parseSync, file: string, source: string): ViteHubDefinitionField[] {
  let object: ESTree.ObjectExpression | undefined
  let builder: string | undefined
  try {
    const program = parse(file, source, { preserveParens: false }).program
    object = findDefinitionObject(program)
    const exported = program.body.find(statement => statement.type === "ExportDefaultDeclaration")
    builder = exported?.type === "ExportDefaultDeclaration" ? calleeName(exported.declaration) : undefined
  }
  catch {
    // Unparseable definition files fall back to the dynamic inspection summary.
  }
  if (!object) {
    return [{ label: "Document", value: builder && builder !== "defineRealtime" ? `built by ${builder}() (not statically inspectable)` : "dynamic definition (not statically inspectable)" }]
  }
  const values = properties(object)
  const editor = values.get("editor")
  const authorize = effectiveProperty(object, "authorize")
  const accessRule = effectiveProperty(object, "access")
  const identify = effectiveProperty(object, "identify")
  const signedIn = authorize !== unresolved && literal(authorize) === true
  const callback = authorize !== unresolved && (authorize?.type === "ArrowFunctionExpression" || authorize?.type === "FunctionExpression")
  const unresolvedAuthorize = authorize === unresolved || (authorize !== undefined && authorize.type !== "Literal" && !callback)
  const unresolvedAccess = accessRule === unresolved || (accessRule !== undefined && accessRule.type !== "Literal")
  const unknown = "unknown: not statically inspectable"
  const access = (rule: string) => {
    if (unresolvedAuthorize || unresolvedAccess) return unknown
    if (callback) return rule
    if (literal(accessRule) === "public") return "public: anyone may read and write"
    if (signedIn) return "every identified user"
    return "missing: the server rejects this definition"
  }
  const identityValue = () => {
    if (identify === unresolved) return unknown
    if (identify?.type === "ArrowFunctionExpression" || identify?.type === "FunctionExpression") {
      if (unresolvedAuthorize) return "identify(); whether it is required is not statically inspectable"
      return signedIn ? "identify(), required" : "identify()"
    }
    if (identify && identify.type !== "Literal") return unknown
    if (unresolvedAuthorize) return "whether a session is used or required is not statically inspectable"
    if (signedIn) return "ViteHub Auth session, required"
    if (callback) return "ViteHub Auth session when signed in"
    return "anonymous; presence names are client-asserted"
  }
  const perDocument = editor?.type === "ArrowFunctionExpression" || editor?.type === "FunctionExpression"
  const identity = { label: "Identity", value: identityValue() }
  if (literal(values.get("document")) === false) {
    return [
      { label: "Document", value: "none: presence only, nothing stored" },
      identity,
      { label: "Access", value: access("authorize() per room, read only") },
    ]
  }
  return [
    { label: "Document", value: describeDocument(values.get("document")) },
    { label: "Editor", value: editor ? perDocument ? "custom codec per document" : `custom codec${editor.type === "Identifier" ? ` (${editor.name})` : ""}` : "built-in Markdown kit" },
    identity,
    { label: "Access", value: access("authorize() per document and mode") },
    { label: "Persistence", value: describePersistence(values.get("persistence")) },
    { label: "History", value: values.has("history") ? "history.checkpoint() enabled" : "none" },
  ]
}

export async function summarizeRealtimeDefinitions(
  projectRoot: string,
  definitions: readonly DiscoveredRealtimeDefinition[],
  driver: RealtimeInspectionDriver,
): Promise<ViteHubDefinitionSummary[]> {
  const { parseSync } = await import("vite")
  return definitions.map((definition) => {
    let source = ""
    try {
      source = readFileSync(definition.handler, "utf8")
    }
    catch {
      // Missing or unreadable handler files fall back to the dynamic inspection summary.
    }
    return {
      fields: [
        ...describeRealtimeDefinitionSource(parseSync, definition.handler, source),
        { label: "Driver", value: driverLabels[driver] },
      ],
      file: relativeDefinitionFile(projectRoot, definition.handler),
      name: definition.name,
      source: definition.source,
    }
  })
}
