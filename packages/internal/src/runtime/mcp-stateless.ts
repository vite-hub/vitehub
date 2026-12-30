import { decodeConsoleBase64url, encodeConsoleBase64url } from "../console-signature.ts"
import { internalErrorDiagnostics } from "../error-diagnostics.ts"
import { isRecord } from "../object.ts"
import { deriveViteHubSecret, readViteHubSecret } from "../secret.ts"
import { getCloudflareEnv } from "./cloudflare-env-lookup.ts"
import type { MCPInputRequest, MCPElicitation } from "h3-mcp-tools"
import type { McpFormElicitation, McpServerInfo } from "./mcp-server.ts"

/**
 * The stateless part of MCP, revision `2026-07-28`: each request names its revision and the client capabilities in
 * `_meta`, there is no `initialize`, and a tool that asks the person ends its call with an `input_required` result. The
 * client calls the tool again with the answer.
 */
export const mcpStatelessVersion = "2026-07-28"

const metaKeys = {
  capabilities: "io.modelcontextprotocol/clientCapabilities",
  serverInfo: "io.modelcontextprotocol/serverInfo",
  version: "io.modelcontextprotocol/protocolVersion",
} as const

const cacheableMethods = new Set(["server/discover", "tools/list", "prompts/list", "resources/list", "resources/templates/list", "resources/read", "skills/list", "skills/get", "resources/directory/read"])
const nameParams = new Map([["prompts/get", "name"], ["resources/read", "uri"], ["tools/call", "name"]])
const errorStatuses: Readonly<Record<number, number>> = { [-32601]: 404, [-32020]: 400, [-32021]: 400, [-32022]: 400 }
const answerTimeMs = 10 * 60_000
const answerActions: ReadonlySet<unknown> = new Set(["accept", "decline", "cancel"])

/** Whether a request uses the stateless protocol. A request without a known revision in `_meta` uses `initialize`. */
export function isStatelessMcpRequest(request: Request, method: string, params: Record<string, unknown>, initializeVersions: readonly string[]): boolean {
  if (method === "initialize") return false
  const version = isRecord(params._meta) ? params._meta[metaKeys.version] : undefined
  if (version === undefined) return request.headers.get("mcp-protocol-version") === mcpStatelessVersion
  return typeof version !== "string" || !initializeVersions.includes(version)
}

export interface McpRequestProblem {
  code: number
  message: string
  data?: unknown
}

function nameHeaderValue(value: string | null): string | undefined {
  const encoded = value === null ? undefined : /^=\?base64\?(.*)\?=$/.exec(value)?.[1]
  if (encoded === undefined) return value ?? undefined
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)))
  }
  catch {
    return undefined
  }
}

/** Why the server must refuse a stateless request: its `_meta`, its revision, or a header that differs from the body. */
export function statelessRequestProblem(request: Request, method: string, params: Record<string, unknown>, supported: readonly string[]): McpRequestProblem | undefined {
  const meta = isRecord(params._meta) ? params._meta : {}
  const version = meta[metaKeys.version]
  if (typeof version !== "string") return { code: -32602, message: `The request needs _meta[${JSON.stringify(metaKeys.version)}], such as ${JSON.stringify(mcpStatelessVersion)}.` }
  if (version !== mcpStatelessVersion) {
    return { code: -32022, message: `Unsupported protocol version ${JSON.stringify(version)}. This server speaks ${supported.join(", ")}.`, data: { supported, requested: version } }
  }
  if (!isRecord(meta[metaKeys.capabilities])) return { code: -32602, message: `The request needs the object _meta[${JSON.stringify(metaKeys.capabilities)}].` }
  const name = params[nameParams.get(method) ?? ""]
  const expected = { "MCP-Protocol-Version": version, "Mcp-Method": method, ...(typeof name === "string" ? { "Mcp-Name": name } : {}) }
  for (const [header, value] of Object.entries(expected)) {
    const sent = header === "Mcp-Name" ? nameHeaderValue(request.headers.get(header)) : request.headers.get(header) ?? undefined
    if (sent !== value) return { code: -32020, message: `Header mismatch: ${header} ${sent === undefined ? "is missing or not valid" : `is ${JSON.stringify(sent)}`}, and the body has ${JSON.stringify(value)}.` }
  }
}

/** The client capabilities that a stateless request declares. */
export function statelessCapabilities(params: Record<string, unknown>): unknown {
  return isRecord(params._meta) ? params._meta[metaKeys.capabilities] : undefined
}

/** How long and for whom a client may keep the list results of the stateless protocol. */
export interface McpCacheHint {
  ttlMs: number
  cacheScope: "public" | "private"
}

const noCache: McpCacheHint = { cacheScope: "private", ttlMs: 0 }

/** The `resultType` and the cache hints that a result of the stateless protocol needs. Without `cache`, clients do not cache it. */
export function statelessResultFields(method: string, cache: McpCacheHint = noCache): Record<string, unknown> {
  return { resultType: "complete", ...(cacheableMethods.has(method) ? { ttlMs: cache.ttlMs, cacheScope: cache.cacheScope } : {}) }
}

/** The JSON-RPC code and the HTTP status of an error on the stateless protocol. An unknown resource is `-32602`. */
export function statelessError(code: number, status: number): { code: number, status: number } {
  return { code: code === -32002 ? -32602 : code, status: errorStatuses[code] ?? status }
}

/** The `_meta` of every result on `2026-07-28`, which names the server. */
export function statelessServerMeta(serverInfo: McpServerInfo): Record<string, unknown> {
  return { [metaKeys.serverInfo]: serverInfo }
}

interface McpAskedQuestion {
  question: string
  response?: Record<string, unknown>
}

type HmacKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>

let processKey: Promise<HmacKey> | undefined
let secretKey: { key: Promise<HmacKey>, root: string } | undefined

function stateKey(root: string | undefined): Promise<HmacKey> {
  if (!root) return processKey ??= crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
  if (secretKey?.root !== root) {
    const key = deriveViteHubSecret(root, "vitehub:mcp:request-state")
      .then(secret => crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { hash: "SHA-256", name: "HMAC" }, false, ["sign", "verify"]))
    secretKey = { key, root }
  }
  return secretKey.key
}

async function sealQuestions(root: string | undefined, binding: string, questions: readonly McpAskedQuestion[]): Promise<string> {
  const encoder = new TextEncoder()
  const payload = encodeConsoleBase64url(encoder.encode(JSON.stringify({ expires: Date.now() + answerTimeMs, questions })))
  const signature = await crypto.subtle.sign("HMAC", await stateKey(root), encoder.encode(`${binding}\n${payload}`))
  return `${payload}.${encodeConsoleBase64url(new Uint8Array(signature))}`
}

async function openQuestions(root: string | undefined, binding: string, state: unknown): Promise<McpAskedQuestion[] | undefined> {
  if (typeof state !== "string") return undefined
  const [payload = "", sealed = "", ...rest] = state.split(".")
  if (rest.length) return undefined
  const signature = decodeConsoleBase64url(sealed)
  const bytes = decodeConsoleBase64url(payload)
  if (!signature || !bytes || !await crypto.subtle.verify("HMAC", await stateKey(root), signature, new TextEncoder().encode(`${binding}\n${payload}`))) return undefined
  const opened: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!isRecord(opened) || typeof opened.expires !== "number" || opened.expires <= Date.now() || !Array.isArray(opened.questions)) return undefined
  return opened.questions.flatMap((entry: unknown) => isRecord(entry) && typeof entry.question === "string"
    ? [{ question: entry.question, ...(isRecord(entry.response) ? { response: entry.response } : {}) }]
    : [])
}

/** The questions that one run of a tool handler asks, and the answers that the client already sent. */
export interface McpQuestionRun {
  /** Each server instance can read the state of this call, because the app has `VITEHUB_SECRET`. */
  anyInstance: boolean
  /** Returns the answer of the client to this question, or throws `INTERNAL_MCP_INPUT_REQUIRED` to end the run. */
  ask(form: McpFormElicitation): Record<string, unknown>
  /** The run asked a question that has no answer yet. */
  pending(): boolean
  /** The `input_required` result with the questions that have no answer. */
  result(): Promise<MCPInputRequest>
}

const questionKey = (index: number) => `question-${index + 1}`

/**
 * Starts a run of a tool handler. The handler runs from the start each time, so a question gets its answer by its place
 * and its text: a different question is asked again. Throws `INTERNAL_MCP_ARGUMENTS_INVALID` for a state that this
 * server did not sign for `binding`, or that is older than 10 minutes.
 */
export async function startQuestionRun(request: Request, binding: string, params: Record<string, unknown>): Promise<McpQuestionRun> {
  const root = readViteHubSecret(getCloudflareEnv({ req: request }) ?? {}) ?? readViteHubSecret(globalThis.process?.env ?? {})
  let questions: McpAskedQuestion[] = []
  if (params.requestState !== undefined) {
    const opened = await openQuestions(root, binding, params.requestState)
    if (!opened) throw internalErrorDiagnostics.INTERNAL_MCP_ARGUMENTS_INVALID({ detail: "The requestState is not valid for this call, or the person took more than 10 minutes. Call the tool again without it." })
    const responses = isRecord(params.inputResponses) ? params.inputResponses : {}
    questions = opened.map((entry, index) => {
      const response = responses[questionKey(index)]
      return entry.response || !isRecord(response) || !answerActions.has(response.action) ? entry : { ...entry, response }
    })
  }
  const requests: Record<string, MCPElicitation> = {}
  let asked = 0
  return {
    anyInstance: root !== undefined,
    ask(form) {
      const index = asked++
      const question = JSON.stringify(form)
      const known = questions[index]
      if (known?.question === question && known.response) return known.response
      questions[index] = { question }
      // SAFETY: The catalog validates the form schema before sending the question.
      requests[questionKey(index)] = { method: "elicitation/create", params: form as MCPElicitation["params"] }
      throw internalErrorDiagnostics.INTERNAL_MCP_INPUT_REQUIRED()
    },
    pending: () => Object.keys(requests).length > 0,
    result: async () => ({ inputRequests: requests, requestState: await sealQuestions(root, binding, questions.slice(0, asked)) }),
  }
}
