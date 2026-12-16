import { defineOperation, operationAccessAllows, operationCall, operationSection } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { bindConsoleAccess, consoleOperationAccess } from "./access.ts"
import { consoleAttachmentRequestBytes, consoleMediaUploadRequestBytes, maximumConsoleDocumentRequestBytes, maximumConsoleMediaRequestBytes, maximumConsoleRpcRequestBytes } from "./limits.ts"
import { consoleRequestError } from "./request.ts"
import { loadConsoleRuntime } from "./runtime.ts"

import type { AnyOperation, OperationApp, OperationDefinition, OperationInit, OperationRunContext, OperationSection } from "@vite-hub/internal/operations"
import type { ConsoleViewerBundle } from "../definitions.ts"
import type { ConsoleAccess } from "./access.ts"
import type { ConsoleRequestEvent } from "./request.ts"

type QueryValue = string | number | boolean | readonly string[] | undefined

interface LegacyRequest {
  agent?: string
  body?: unknown
  id?: string
  query?: Record<string, QueryValue>
}

/** The operation app with the Console access of the caller. */
export type ConsoleOperationApp = Omit<OperationApp, "access"> & { access: ConsoleAccess }

/** The context of a Console operation handler: `ctx.app` has the checked Console access. */
export type ConsoleOperationContext = Omit<OperationRunContext, "app"> & { app: ConsoleOperationApp }

/** Builds the request event that a Console route handler reads, for a call of an operation. */
export function legacyEvent(route: string, method: "GET" | "POST", request: LegacyRequest, { app }: ConsoleOperationContext): ConsoleRequestEvent {
  const id = request.id ? `/${encodeURIComponent(request.id)}` : ""
  const url = new URL(`/_vitehub/api/${route}${id}`, "http://vitehub.local")
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined) continue
    if (Array.isArray(value)) value.forEach(entry => url.searchParams.append(key, entry))
    else url.searchParams.set(key, String(value))
  }
  const params: Record<string, string> = {}
  if (request.agent) params.agent = request.agent
  if (request.id) params.id = request.id
  const body = method === "POST" && request.body !== undefined ? JSON.stringify(request.body) : undefined
  const event: ConsoleRequestEvent = {
    context: Object.keys(params).length ? { params } : undefined,
    "~standard": {
      vendor: "vitehub-console",
      req: new Request(url, { headers: app.request?.headers, ...(method === "POST" ? { method, body } : {}), signal: app.request?.signal }),
      res: app.response ?? {},
      runtime: app.env ? { cloudflare: { env: app.env } } : {},
      ...(app.waitUntil ? { waitUntil: app.waitUntil } : {}),
    },
  }
  return bindConsoleAccess(app.access, event)
}

/** A string input field. */
export const text = v.string()
/** An optional string input field. */
export const optionalText = v.optional(v.string())
/** An optional integer input field. */
export const optionalCount = v.optional(v.pipe(v.number(), v.integer()))
/** A record input field. */
export const record = v.record(v.string(), v.unknown())

function selectionError(): Error {
  return consoleRequestError(400, "A valid definition section is required.")
}

/** Returns the result of a Console action, or throws when the handler denied the section. */
export function actionResult(result: unknown): unknown {
  if (result instanceof Response) throw consoleRequestError(result.status, "This Console access does not include this section.")
  return result
}

/** Large calls put the operation name first in the envelope, so the RPC can classify them within 64 KiB. */
export const consoleOperationRequestBytes = {
  "agents.invoke": consoleAttachmentRequestBytes + maximumConsoleRpcRequestBytes,
  "documents.action": maximumConsoleDocumentRequestBytes + maximumConsoleRpcRequestBytes,
  "media.action": maximumConsoleMediaRequestBytes + maximumConsoleRpcRequestBytes,
  "media.crop": consoleMediaUploadRequestBytes,
  "media.upload": consoleMediaUploadRequestBytes,
} as const

/** Defines an operation that checks the Console access of the caller and loads the Console runtime before it runs. */
export function defineConsoleOperation<const Name extends string, Input, Output, Accepts = Input>(definition: Omit<OperationInit<Input, Output, Accepts>, "run" | "section"> & { name: Name, section: OperationSection<Input>, run: (input: Input, ctx: ConsoleOperationContext) => Output | Promise<Output> }): OperationDefinition<Input, Output, Name, Accepts> {
  return defineOperation({
    ...definition,
    user: false,
    async run(input, ctx) {
      const access = await consoleOperationAccess(ctx)
      if (!operationAccessAllows(access, operationSection(definition, input), operationCall(definition, input))) {
        throw consoleRequestError(403, "This Console access does not include this operation.")
      }
      await loadConsoleRuntime()
      return definition.run(input, { ...ctx, app: { ...ctx.app, access } })
    },
  })
}

const definitionsList = defineConsoleOperation({
  description: "Read the definitions of one Console section.",
  exclude: { cli: "The Console page reads it to show a section. Use `vitehub inspect` for definitions in a terminal." },
  input: v.strictObject({ section: text }),
  kind: "read",
  mcp: { catalog: true },
  name: "definitions.list",
  run: async ({ section }, ctx) => {
    if (!section) throw selectionError()
    return (await import("./definitions.get.ts")).listConsoleDefinitions({ section }, ctx.app.access)
  },
  section: input => input.section,
})

const projectGet = defineConsoleOperation({
  description: "Read the project: its name, the vite-hub version, the time and Git commit of its production build, its open Comments threads, and the sections and operations that this access may use.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "project.get",
  run: async (_input, ctx) => (await import("./project.ts")).readConsoleProject(ctx, { navigation: ctx.caller === "ui" }),
  section: false,
})

/** Only the generated project runtime registers the viewers built from its installed plugins. */
export function consoleViewerOperation(viewers: readonly ConsoleViewerBundle[]): OperationDefinition<{ section: string, entry: string }, ConsoleViewerBundle, "sections.viewer"> {
  return defineConsoleOperation({
    description: "Read the compiled Vue viewer of a Console section.",
    exclude: { cli: "Only the Console page renders a viewer.", mcp: "Only the Console page renders a viewer." },
    input: v.strictObject({ section: text, entry: text }),
    kind: "read",
    name: "sections.viewer",
    section: input => input.section,
    run({ section, entry }, ctx) {
      const viewer = viewers.find(item => item.section === section && item.entry === entry)
      if (!viewer || ctx.caller !== "ui") throw consoleRequestError(404, "Console viewer not found.")
      return viewer
    },
  })
}

const sectionsList = defineConsoleOperation({
  description: "List the Console sections that this access may open.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "sections.list",
  run: async (_input, ctx) => (await import("./sections.get.ts")).listConsoleSections(ctx.app.access),
  section: false,
})

/** The operations that `vite-hub` owns for every Console. Each configured primitive adds its own operations through one lazy import. */
export const consoleOperations: readonly AnyOperation[] = [
  definitionsList,
  projectGet,
  sectionsList,
]
