import { toStandardJsonSchema } from "@valibot/to-json-schema"
import * as v from "valibot"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { FormSource, FormSubmitError } from "@vite-hub/forms"
import type { McpContentBlock, McpIcon, McpMeta, McpPromptMessage, McpPromptResult, McpResourceContents, McpSkills, McpToolAnnotations, McpToolResult } from "@vite-hub/internal/runtime/mcp-server"
import type { H3Event } from "h3"

export type { McpContentBlock, McpIcon, McpMeta, McpPromptMessage, McpPromptResult, McpResourceContents, McpSkills, McpToolAnnotations, McpToolResult } from "@vite-hub/internal/runtime/mcp-server"

declare global {
  namespace ViteHub {
    interface McpRegistry {}
  }
}

/** A Standard Schema that also gives its JSON Schema, such as a Zod 4 object or Valibot's `toStandardJsonSchema()`. */
export type McpToolInput = StandardSchemaV1 & StandardJSONSchemaV1

/** The person and the MCP client of a request that `mcpOAuth()` signed in. */
export interface McpToolCaller {
  /** The Auth user, read again for each request, so a deleted or banned person has no access. */
  user: { id: string, email?: string | null, name?: string | null, image?: string | null, [key: string]: unknown }
  /** The scopes that the person approved. */
  scopes: string[]
  /** The OAuth client id. */
  clientId: string | undefined
  /** The name that the client registered, such as "Claude Code". For an Agent call, the name of the Agent. */
  clientName: string | undefined
  /** Present when an Agent calls the tools in process through `appMcp()` of `vite-hub/mcp/agent`. */
  agent?: McpAgentCaller
}

/** The Agent run that calls the app MCP server in process. */
export interface McpAgentCaller {
  /** The name of the Agent, when the host knows it. */
  name: string | undefined
  /** The Invoker of the run, as the Agent resolved it. */
  invoker: {
    id: string
    kind?: string
    label?: string
    email?: { address: string, domain: string }
    meta?: Record<string, unknown>
  }
}

/**
 * The `caller` of the handlers: what `resolveCaller` of `server/mcp.ts` returns, else the signed-in {@link McpToolCaller}
 * or `undefined`.
 */
export type McpCaller = ViteHub.McpRegistry extends { hooks: McpHooks<infer TCaller> } ? TCaller : McpToolCaller | undefined

/** The second argument of a tool, prompt, or resource handler. */
export interface McpToolContext {
  /** The H3 event of the MCP request. `event.req` is the web `Request`. */
  event: H3Event
  /**
   * The signed-in caller when `mcpOAuth()` protects the server, else `undefined`. With `resolveCaller` in
   * `server/mcp.ts`, it is the value that `resolveCaller` returns.
   */
  caller: McpCaller
}

/**
 * The answer of the person to `elicit()`: `[undefined, { action: "accept", data }]` with the checked values,
 * `[undefined, { action: "decline" }]` or `"cancel"` when the person did not answer, or `[error]` with the issue of each
 * field, the same issues as the form route.
 */
export type McpElicitResult<TSchema extends StandardSchemaV1>
  = | [FormSubmitError, undefined]
    | [undefined, { action: "accept", data: StandardSchemaV1.InferOutput<TSchema> } | { action: "decline" | "cancel" }]

/** The second argument of a tool handler. */
export interface McpToolHandlerContext extends McpToolContext {
  /**
   * The `_meta` of the `tools/call` request, when the client sent an object, else `undefined`. Clients put data there,
   * such as a progress token or the id of a conversation. Do not trust it: the client chooses every value.
   */
  meta?: McpMeta
  /**
   * Asks the person for the fields of a form in the middle of the call, through the MCP client (MCP elicitation). The
   * form is a `defineForm()` form or a Standard Schema of a flat object. The person has 10 minutes to answer.
   *
   * Call it before side effects. On MCP `2026-07-28`, it throws to end the call with the question, and the handler runs
   * again from the start with the answer. On older revisions, it waits, and the answer to the `tools/call` is an SSE stream.
   *
   * It throws `MCP_ELICITATION_CLIENT_UNSUPPORTED` when the client did not declare the elicitation capability, and
   * `MCP_ELICITATION_HOST_UNSUPPORTED` in a build for a host where the answer can reach another server instance, such as
   * Cloudflare Workers or Vercel, unless `VITEHUB_SECRET` is set and the client uses `2026-07-28`. Do not ask for passwords, API keys, or payment details.
   */
  elicit: <TSchema extends StandardSchemaV1>(form: FormSource<TSchema>, options: { message: string }) => Promise<McpElicitResult<TSchema>>
}

/**
 * What a handler of a tool with `output` returns: a value of the input type of `output`, or a `{ content }` result whose
 * `structuredContent` has that type. A result with `isError: true` needs no `structuredContent`.
 */
export type McpToolReturn<TOutput extends McpToolInput | undefined>
  = TOutput extends McpToolInput
    ? StandardSchemaV1.InferInput<TOutput> | ({ content: McpContentBlock[], _meta?: McpMeta } & (
      | { structuredContent: StandardSchemaV1.InferInput<TOutput>, isError?: boolean }
      | { structuredContent?: Record<string, unknown>, isError: true }
    ))
    : unknown

/** One tool of the app MCP server, the default export of a file in `server/mcp/tools/`. The file name is the tool name. */
export interface McpToolDefinition<TInput extends McpToolInput | undefined = McpToolInput | undefined, TOutput extends McpToolInput | undefined = McpToolInput | undefined> {
  /** A short name for people, such as "List drops". */
  title?: string
  /** What the tool does and when an Agent calls it. Agents read it to pick the tool. */
  description: string
  /** The arguments. The server checks them before the handler runs and lists their JSON Schema in `tools/list`. */
  input?: TInput
  /**
   * The shape of the result. `tools/list` shows its JSON Schema as `outputSchema`. The server checks the object that the
   * handler returns, or the `structuredContent` of a `{ content }` result, and sends the value that the schema outputs as
   * `structuredContent`, and uses the same JSON as text for a raw result. A value that does not match is a server bug:
   * the server logs it and the Agent reads that the tool failed. A result with `isError: true` is not checked.
   */
  output?: TOutput
  annotations?: McpToolAnnotations
  /**
   * What `tools/list` shows in the `_meta` of the tool. With MCP Apps, `{ ui: { resourceUri: "ui://…" } }` names the
   * resource whose HTML the client shows for the result.
   */
  _meta?: McpMeta
  /**
   * `"public"` lets anyone call the tool without sign-in: on `mcp.route` with `mcp.auth: "optional"`, else on
   * `mcp.publicRoute`. Without a token, `caller` is `undefined`. Set it only with one of them; else the server fails
   * with `MCP_R0001`.
   */
  access?: "public"
  public?: never
  /**
   * The OAuth scopes that a signed-in caller needs, such as `["lessons:write"]`. `tools/list` shows them in
   * `securitySchemes`. With `auth: true`, a caller without them does not see the tool and a call answers `403` with an
   * `insufficient_scope` challenge. With `auth: "optional"`, a call returns a tool error with that challenge.
   */
  scopes?: readonly string[]
  /**
   * Runs the call. A string becomes one text block. Another value becomes JSON text, and an object is also the
   * `structuredContent`. An object with a `content` array of blocks, such as `{ content: [{ type: "image", ... }] }`, is
   * sent as the MCP tool result, with its `structuredContent`, `isError`, and `_meta`. With `output`, the return type
   * follows the schema.
   */
  handler: (
    input: TInput extends McpToolInput ? StandardSchemaV1.InferOutput<TInput> : Record<string, never>,
    context: McpToolHandlerContext,
  ) => McpToolReturn<TOutput> | Promise<McpToolReturn<TOutput>>
}

/**
 * Define one tool of the app MCP server. Put it in `server/mcp/tools/<name>.ts` as the default export, and turn the
 * server on with `vitehub({ mcp: true })`. It answers at `/mcp`.
 *
 * ```ts [server/mcp/tools/add.ts]
 * import { defineMcpTool } from "vite-hub/mcp"
 * import { z } from "zod"
 *
 * export default defineMcpTool({
 *   description: "Add two numbers.",
 *   input: z.object({ a: z.number(), b: z.number() }),
 *   handler: ({ a, b }) => ({ sum: a + b }),
 * })
 * ```
 *
 * A thrown {@link McpToolError}, or an error with a 4xx `status` such as H3's `HTTPError`, is a tool error with its
 * message, so the Agent can fix the call. Other errors are logged and the Agent reads only that the tool failed.
 */
export function defineMcpTool<TInput extends McpToolInput | undefined = undefined, TOutput extends McpToolInput | undefined = undefined>(definition: McpToolDefinition<TInput, TOutput>): McpToolDefinition<TInput, TOutput> {
  return definition
}

const feedbackTypes = ["missing_capability", "issue", "praise", "other"] as const
const feedbackGuidance = "Report each distinct problem once, even after a workaround. Omit secrets, personal information, and customer data. If reporting fails, continue the task without retrying or reporting that failure."

/** Add this text to `mcp.instructions` to ask agents for feedback when they connect. Pass the tool name if you renamed the file. */
export function mcpFeedbackInstructions(toolName = "report_limitation") {
  return `If ${toolName} is listed, call it for missing capabilities, slow or failed tool calls, misleading results, or unnecessary workarounds on this server. ${feedbackGuidance}`
}

/** Feedback from an MCP client about the app's tools. */
export type McpFeedbackReport = {
  feedback_type: typeof feedbackTypes[number]
  summary: string
  details?: string
  tool_name?: string
  task_completed?: boolean
}

export interface McpFeedbackToolOptions extends Pick<McpToolDefinition, "title" | "access" | "scopes" | "annotations"> {
  description?: string
  /** Save or forward the report. Return a string to replace the acknowledgement, or throw if delivery fails. */
  handler: (report: McpFeedbackReport, context: McpToolHandlerContext) => void | string | Promise<void | string>
}

type McpFeedbackInput = StandardSchemaV1<McpFeedbackReport> & StandardJSONSchemaV1<McpFeedbackReport>

function createFeedbackInput(): McpFeedbackInput {
  const text = (max: number) => v.pipe(v.string(), v.maxLength(max), v.regex(/\S/, "Enter non-blank text."))
  const standard = toStandardJsonSchema(v.strictObject({
    feedback_type: v.picklist(feedbackTypes),
    summary: text(2048),
    details: v.optional(text(2048)),
    tool_name: v.optional(text(256)),
    task_completed: v.optional(v.boolean()),
  }))["~standard"]
  const { input, output } = standard.jsonSchema
  const schema = input({ target: "draft-2020-12" })
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        input: options => options.target === "draft-2020-12" && !options.libraryOptions ? schema : input(options),
        output,
      },
    },
  }
}

let feedbackInput: McpFeedbackInput | undefined

/** Define a feedback tool in server/mcp/tools/report_limitation.ts. The app chooses where to send reports. */
export function defineMcpFeedbackTool({ handler, description, annotations, ...options }: McpFeedbackToolOptions): McpToolDefinition<McpFeedbackInput, undefined> {
  return defineMcpTool({
    ...options,
    description: description ?? `Send feedback to the developers. Use missing_capability for a missing tool, filter, or data. Use issue for a slow or failing tool or a misleading result. Describe what you needed and what happened. ${feedbackGuidance}`,
    annotations: { readOnlyHint: false, destructiveHint: false, ...annotations },
    input: feedbackInput ??= createFeedbackInput(),
    async handler(report, context) {
      return await handler(report, context) ?? "Feedback received."
    },
  })
}

/**
 * An error whose message the Agent may read, such as "Retry in a few minutes.". Throw it anywhere under a tool handler,
 * with any `status`: the call answers with a tool error (`isError: true`) that has this message, and the server does
 * not log it. `onToolCall` still gets it as `error`, with its `cause`. Any other error without a 4xx `status` stays
 * hidden: the Agent reads only that the tool failed.
 */
export class McpToolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "McpToolError"
  }
}

/** One tool call, as `onToolCall` of `server/mcp.ts` sees it after the handler ran. */
export interface McpToolCall<TCaller = McpCaller> {
  /** The tool name. */
  name: string
  /** The arguments after the input schema checked them. */
  input: unknown
  /** The caller that the handler got. `undefined` when `resolveCaller` threw. */
  caller: TCaller | undefined
  /** The H3 event of the MCP request. */
  event: H3Event
  /** The `_meta` of the `tools/call` request, when the client sent an object. It is data of the client: do not trust it. */
  meta?: McpMeta
  /** How long the handler ran, in milliseconds. */
  durationMs: number
  /** The result that the Agent reads. A failed call has `isError: true`. */
  result: McpToolResult
  /** What the handler or `resolveCaller` threw. Absent when nothing threw. */
  error?: unknown
}

/**
 * One answered JSON-RPC request, as `onRequest` of `server/mcp.ts` sees it. It has `result`, or `error` when the server
 * answered with a JSON-RPC error.
 */
export type McpRequest<TCaller = McpCaller> = {
  /** The H3 event of the MCP request. */
  event: H3Event
  /** The signed-in caller, or, with `resolveCaller`, its result for this request. If the configured hook did not run or threw, this is `undefined`. */
  caller: TCaller | undefined
  /** The JSON-RPC method, such as `tools/call`. */
  method: string
  /** The `params` of the request, as the client sent them. */
  params: Readonly<Record<string, unknown>>
  /** The time from the start of the request to the answer, in milliseconds. A tool call that asks the person includes the wait. */
  durationMs: number
} & (
  | { result: Readonly<Record<string, unknown>>, error?: never }
  | { result?: never, error: { code: number, message: string } }
)

/** What `resolveTools` of `server/mcp.ts` gets. */
export interface McpResolveToolsContext<TCaller = McpToolCaller | undefined> {
  /** The H3 event of the MCP request. */
  event: H3Event
  /** What `resolveCaller` returns, else the signed-in caller. */
  caller: TCaller
  /** The method of the request. */
  method: "tools/list" | "tools/call"
  /** The tools of the server by name, from the files in `server/mcp/tools/`. */
  tools: Record<string, McpToolDefinition>
}

/** The default export of `server/mcp.ts`: functions that the app MCP server calls for each request. */
export interface McpHooks<TCaller = McpToolCaller | undefined> {
  /**
   * Accepts a bearer token that is not an access token of `mcpOAuth()`, such as an API key, and returns its caller.
   * `resolveCaller` and the handlers then get it as they get the caller of an access token. Return `undefined` to
   * answer `401`. It runs only when the server checks tokens, for a token that `mcpOAuth()` did not accept.
   */
  verifyToken?(context: { event: H3Event, token: string }): McpToolCaller | undefined | Promise<McpToolCaller | undefined>
  /**
   * Maps the caller of a request to the app's own identity, such as a user row with its team. The server calls it once
   * per request, before the first tool, prompt, or resource handler, and passes its result as `caller`. `caller` here is
   * the signed-in caller of `mcpOAuth()` or of `verifyToken`, else `undefined`. Throw an error with a 4xx `status` to refuse the call with
   * its message.
   */
  resolveCaller?(context: { event: H3Event, caller: McpToolCaller | undefined }): TCaller | Promise<TCaller>
  /**
   * Gives the tools of one request, such as to hide a tool from a person or to change an input schema for an account.
   * It runs once for a `tools/list` or a `tools/call`, after the token check and after `resolveCaller`, and not for
   * `initialize`, prompts, or resources. Return the tools of the request by name: leave one out to hide it, return a
   * changed definition to replace it, or add one. `tools/list`, scopes, and `access` use the result, and a call to a name
   * that it leaves out gets the answer for an unknown tool. Throw an error with a 4xx `status` to refuse the request with
   * its message. Other errors are logged and fail the request.
   */
  resolveTools?(context: McpResolveToolsContext<TCaller>): Record<string, McpToolDefinition> | Promise<Record<string, McpToolDefinition>>
  /** Runs after each tool call whose arguments passed the input schema, such as to log the call. Its errors are logged. */
  onToolCall?(call: McpToolCall<TCaller>): void | Promise<void>
  /**
   * Runs once for each JSON-RPC request that the server answered, with the answer: `server/discover`, `initialize`, `ping`,
   * `tools/list`, `tools/call`, prompts, resources, and unknown methods, also the requests of `appMcp()`. It does not run for
   * notifications, for the answers of the client to an elicitation, for a body that is not a JSON-RPC request, or for a
   * request that failed authentication. It never calls `resolveCaller` or `resolveTools`. Its errors are logged and do
   * not change the answer.
   *
   * A failed tool is a `result` with `isError: true`. Arguments that fail `input` are such a result on protocol
   * `2025-11-25` and newer, and an `error` with code `-32602` on older revisions. `result` is the object that the server sends, not
   * a copy. Use `onRequest` to count requests and `onToolCall` for the typed view of one validated tool call.
   */
  onRequest?(request: McpRequest<TCaller>): void | Promise<void>
  /**
   * The Agent Skills of the server, as `skillsMcp(skills)` of `vite-hub/skills` gives them. The server then answers
   * `skills/list` and `skills/get` of the MCP Skills extension, lists each skill file in `resources/list`, reads it with
   * `resources/read`, and announces `io.modelcontextprotocol/skills` in its capabilities. Every route serves them, also
   * to a request without a token on `auth: "optional"`.
   */
  skills?: McpSkills
}

/**
 * Define the hooks of the app MCP server. Put them in `server/mcp.ts` as the default export. The type of the value that
 * `resolveCaller` returns becomes the type of `caller` in every handler.
 *
 * ```ts [server/mcp.ts]
 * import { defineMcpHooks } from "vite-hub/mcp"
 *
 * export default defineMcpHooks({
 *   verifyToken: ({ token }) => token.startsWith("key_") ? findApiKeyCaller(token) : undefined,
 *   resolveCaller: ({ caller }) => caller && findMember(caller.user.id),
 *   onToolCall: ({ name, durationMs, result }) => console.info(name, durationMs, result.isError),
 * })
 * ```
 */
export function defineMcpHooks<TCaller = McpToolCaller | undefined>(hooks: McpHooks<TCaller>): McpHooks<TCaller> {
  return hooks
}

/** A Standard Schema with a JSON Schema for the arguments of a prompt. Each field is a string. */
export type McpPromptInput = StandardSchemaV1<Record<string, string | undefined>, unknown> & StandardJSONSchemaV1

/** One prompt of the app MCP server, the default export of a file in `server/mcp/prompts/`. The file name is the prompt name. */
export interface McpPromptDefinition<TInput extends McpPromptInput | undefined = McpPromptInput | undefined> {
  /** A short name for people, such as "Address review feedback". */
  title?: string
  /** What the prompt does. Clients show it when people pick a prompt. */
  description?: string
  /**
   * The arguments: an object schema with string fields. `prompts/list` shows each field as an argument, with its
   * description, and the server checks the arguments with the schema before the handler runs.
   */
  input?: TInput
  /** `"public"` lets anyone get the prompt without sign-in, on `mcp.publicRoute` or with `mcp.auth: "optional"`. Then `caller` is `undefined`. */
  access?: "public"
  public?: never
  /**
   * Makes the messages. A string becomes one user message. An array is the messages. An object with `messages` is the
   * MCP prompt result.
   */
  handler: (
    input: TInput extends McpPromptInput ? StandardSchemaV1.InferOutput<TInput> : Record<string, never>,
    context: McpToolContext,
  ) => string | McpPromptMessage[] | McpPromptResult | Promise<string | McpPromptMessage[] | McpPromptResult>
}

/**
 * Define one prompt of the app MCP server. Put it in `server/mcp/prompts/<name>.ts` as the default export.
 *
 * ```ts [server/mcp/prompts/review.ts]
 * import { defineMcpPrompt } from "vite-hub/mcp"
 * import { z } from "zod"
 *
 * export default defineMcpPrompt({
 *   description: "Review a pull request.",
 *   input: z.object({ number: z.string().describe("The pull request number.") }),
 *   handler: ({ number }) => `Read pull request ${number} and list its bugs.`,
 * })
 * ```
 */
export function defineMcpPrompt<TInput extends McpPromptInput | undefined = undefined>(definition: McpPromptDefinition<TInput>): McpPromptDefinition<TInput> {
  return definition
}

/** A resource that `resources/list` shows for a template resource. */
export interface McpListedResource {
  uri: string
  /** Defaults to the URI. */
  name?: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
}

/** The second argument of a resource handler. */
export interface McpResourceContext extends McpToolContext {
  /** The values of the `uriTemplate` variables. Empty for a resource with a fixed `uri`. */
  variables: Record<string, string>
}

/** What a resource handler returns: text, bytes, the MCP contents, or `undefined` when no such resource exists. */
export type McpResourceValue = string | Uint8Array | { contents: McpResourceContents[] } | undefined | null

interface McpResourceFields {
  title?: string
  description?: string
  mimeType?: string
  _meta?: McpMeta
  access?: "public"
  public?: never
  handler: (uri: string, context: McpResourceContext) => McpResourceValue | Promise<McpResourceValue>
}

/**
 * One resource of the app MCP server, the default export of a file in `server/mcp/resources/`. The file name is the
 * resource name. Set `uri` for one resource, or `uriTemplate` for a family of resources, such as one per file.
 */
export type McpResourceDefinition = McpResourceFields & (
  | { /** The URI of the resource, such as `docs://changelog`. */ uri: string, uriTemplate?: never, list?: never }
  | {
    uri?: never
    /** An RFC 6570 URI template, such as `skill://{name}/{+path}`. `{name}` matches one path segment, and `{+path}` also matches `/`. */
    uriTemplate: string
    /** The resources of the template that `resources/list` shows. Without it, clients find them through `resources/templates/list`. */
    list?: (context: McpToolContext) => McpListedResource[] | Promise<McpListedResource[]>
  }
)

/**
 * Define one resource of the app MCP server. Put it in `server/mcp/resources/<name>.ts` as the default export.
 *
 * ```ts [server/mcp/resources/changelog.ts]
 * import { defineMcpResource } from "vite-hub/mcp"
 *
 * export default defineMcpResource({
 *   uri: "docs://changelog",
 *   mimeType: "text/markdown",
 *   handler: () => "# Changelog",
 * })
 * ```
 */
export function defineMcpResource<TDefinition extends McpResourceDefinition>(definition: TDefinition): TDefinition {
  return definition
}

/** The `serverInfo` that MCP clients show. An icon `src` or `websiteUrl` that starts with `/` is a path on the request origin. */
export interface McpServerInfoOptions {
  /** Defaults to the app name. */
  name?: string
  /** Defaults to `name`. */
  title?: string
  /** Defaults to `"1"`. */
  version?: string
  description?: string
  websiteUrl?: string
  icons?: McpIcon[]
}

/** Options of `vitehub({ mcp })`. */
export interface McpOptions {
  /** The route of the MCP server. Defaults to `/mcp`. */
  route?: string
  /**
   * Require an OAuth access token from `mcpOAuth()` of `vite-hub/auth/mcp`. Defaults to `true`, and then the app needs
   * `auth`. Set `false` to let anyone call every tool, or to check callers in each handler. Set `"optional"` to serve
   * one route to everyone: anyone may list the tools and call those with `access: "public"`, and a call to another tool
   * without a token returns a tool error with an `mcp/www_authenticate` challenge, so ChatGPT asks the person to sign in.
   */
  auth?: boolean | "optional"
  /**
   * A second route, such as `/mcp`, that serves only the tools with `access: "public"`, with no sign-in. MCP clients do not
   * sign in on a route that answers without a token, so the tools that need a person stay on `route`. Needs `auth: true`.
   */
  publicRoute?: string
  /** What `initialize` tells the Agent about the server, such as which tool to call first. Defaults to a short generic text. */
  instructions?: string
  /** The name, title, version, description, website, and icons that MCP clients show. */
  serverInfo?: McpServerInfoOptions
  /**
   * Other origins that may call the server from a browser, such as `["https://app.example.com"]`. The server always
   * answers its own origin. A request whose `Origin` header names any other origin gets HTTP 403. Requests without
   * `Origin`, as most MCP clients send them, are not checked.
   */
  allowedOrigins?: string[]
  /**
   * Let MCP `2026-07-28` clients keep `server/discover`, the lists, and `resources/read` for `ttlMs` milliseconds. A route
   * that needs no sign-in (`auth: false`, or `publicRoute`) marks them public, so shared caches may keep them. A route
   * that checks tokens or has a `resolveCaller` or `resolveTools` hook marks them private. Set it only when the lists
   * and resources are the same for each request. Defaults to no caching.
   */
  cache?: { ttlMs: number }
}
