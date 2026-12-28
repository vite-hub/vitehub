/**
 * The handler of `observability.otlp.ingest`: `POST <path>/v1/traces` writes OTLP/JSON spans into the Console
 * invocation journal, and `/v1/logs` and `/v1/metrics` answer `200 {}` and discard the body.
 *
 * Production fails closed. A request needs the bearer token (the `token` option or `VITEHUB_OTLP_INGEST_TOKEN`) and
 * the `authorize` check when it is set. Without a token and without `authorize`, the route answers 404 as if it were
 * not mounted. A development server with neither takes loopback requests only. The Console cookie never signs in.
 * The wire body is capped while it streams, and a gzip body is capped again after it expands.
 */
import { ingestOtlpTraces } from "@vite-hub/agent"
import { checkServiceToken } from "@vite-hub/env"
import { isViteHubBearerSecretEqual } from "@vite-hub/internal/secret"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"

import { isConsoleDevelopmentBuild } from "./development.ts"
import { isEmptyConsoleJournal, loadConsoleInvocations } from "./invocations.ts"
import { isConsoleLoopbackRequest } from "./loopback.ts"

import type { AgentTelemetryContentOptions } from "@vite-hub/agent"

const tokenEnv = "VITEHUB_OTLP_INGEST_TOKEN"
const defaultMaxBytes = 4 * 1024 * 1024
const expansionLimit = 4
const fix = "Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json in the app that sends the traces."
const signals = new Set(["traces", "logs", "metrics"])

export interface OtlpIngestHandlerOptions {
  /** Extra check that runs after the token. Return `true` to accept the request. */
  authorize?: (request: Request) => boolean | Promise<boolean>
  /** Content categories to keep. Only metadata by default. */
  content?: AgentTelemetryContentOptions | boolean
  /** The largest request body in bytes, and a quarter of the largest body after gzip. Default 4 MiB. */
  maxBytes?: number
  /** Spans in one request. At most 512. */
  maxSpans?: number
  /** Bearer token. `VITEHUB_OTLP_INGEST_TOKEN` is checked too. */
  token?: string
}

function reply(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return Response.json(body, { headers: { "cache-control": "no-store", ...headers }, status })
}

function failure(status: number, error: string, extra: Record<string, string> = {}): Response {
  return reply(status, { error, ...extra })
}

async function readCapped(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = stream?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

async function authenticate(request: Request, options: OtlpIngestHandlerOptions): Promise<"denied" | "missing" | "ok"> {
  const [envError] = checkServiceToken(request, tokenEnv)
  const tokenRequired = Boolean(options.token) || envError?.code !== "ENV_SERVICE_TOKEN_UNSET"
  if (!tokenRequired && !options.authorize) return "missing"
  if (tokenRequired && Boolean(envError) && !isViteHubBearerSecretEqual(request.headers.get("authorization"), options.token)) return "denied"
  return !options.authorize || await options.authorize(request) ? "ok" : "denied"
}

function rejected(request: Request): Response | undefined {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (type === "application/json") return undefined
  return failure(415, "The OTLP route takes application/json only.", { fix })
}

/** The `{ fetch }` of the three OTLP routes. It reads the signal from the end of the path. */
export function createOtlpIngestHandler(options: OtlpIngestHandlerOptions = {}): { fetch: (request: Request) => Promise<Response> } {
  const maxBytes = options.maxBytes ?? defaultMaxBytes
  return {
    async fetch(request) {
      const signal = new URL(request.url).pathname.split("/").pop() ?? ""
      if (request.method !== "POST" || !signals.has(signal)) return failure(404, "Not found.")
      const access = await authenticate(request, options)
      if (access === "denied") return failure(401, "The OTLP route needs a valid bearer token.", { fix: `Send Authorization: Bearer <token>. The server reads the token from ${tokenEnv} or observability.otlp.ingest.token.` })
      if (access === "missing") {
        if (!isConsoleDevelopmentBuild()) return failure(404, "Not found.")
        if (!await isConsoleLoopbackRequest(request, { access: "local", remoteAddress: getStandardContext(request).runtime?.clientAddress })) {
          return failure(403, "This development server takes OTLP requests only from this computer.")
        }
      }
      const unsupported = rejected(request)
      if (unsupported) return unsupported
      if (signal !== "traces") return reply(200, {})
      const encoding = request.headers.get("content-encoding")?.trim().toLowerCase()
      if (encoding && encoding !== "identity" && encoding !== "gzip") return failure(415, "The OTLP route takes an identity or gzip body only.")
      if (Number(request.headers.get("content-length")) > maxBytes) return failure(413, "The OTLP body is too large.")
      const wire = await readCapped(request.body, maxBytes)
      if (!wire) return failure(413, "The OTLP body is too large.")
      let bytes: Uint8Array | undefined = wire
      if (encoding === "gzip") {
        try {
          bytes = await readCapped(new Blob([wire]).stream().pipeThrough(new DecompressionStream("gzip")), maxBytes * expansionLimit)
        }
        catch {
          return failure(400, "The gzip body is not valid.")
        }
        if (!bytes) return failure(413, "The OTLP body is too large after gzip expands it.")
      }
      let payload: unknown
      try {
        payload = JSON.parse(new TextDecoder().decode(bytes))
      }
      catch {
        return failure(400, "The OTLP body is not valid JSON.")
      }
      const journal = await loadConsoleInvocations()
      if (isEmptyConsoleJournal(journal)) return failure(409, "The Agent Invocation journal is disabled.")
      const result = await ingestOtlpTraces(journal, payload, { content: options.content, maxSpans: options.maxSpans })
      if (!result.ok) return failure(result.code === "too-many-spans" || result.code === "payload-too-large" ? 413 : 400, result.message)
      return reply(200, result.rejectedSpans ? { partialSuccess: { errorMessage: "Some spans were not valid.", rejectedSpans: String(result.rejectedSpans) } } : {})
    },
  }
}
