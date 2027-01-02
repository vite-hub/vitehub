import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { addViteHubRouteBaseModule, viteHubPageToolsBase } from "@vite-hub/internal/build/page-tools"
import { VITEHUB_PROJECT_ROOT, resolveViteHubProjectRoot, viteHubNitroCodeDir } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import type { AgentTelemetryContentOptions } from "@vite-hub/agent"
import type { Plugin, UserConfig } from "vite"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

/** `observability.otlp.ingest`: accept OTLP/JSON traces from an agent that runs elsewhere. */
export interface OtlpIngestOptions {
  /** A server file whose default export is `(request: Request) => boolean | Promise<boolean>`. It runs after the token. */
  authorize?: string
  /** Content categories to keep from the payloads. Default: metadata only. */
  content?: AgentTelemetryContentOptions | boolean
  /** The largest request body in bytes. A gzip body may expand to four times this. Default 4 MiB, 4194304. */
  maxBytes?: number
  /** Spans accepted in one request. At most 512, which is the default. */
  maxSpans?: number
  /** Where the routes live: `<path>/v1/traces`, `/v1/logs` and `/v1/metrics`. Default `/_vitehub/otlp`. */
  path?: string
  /** Bearer token. Without it, `VITEHUB_OTLP_INGEST_TOKEN` must be set on the server, or `authorize` must be set. */
  token?: string
}

export interface OtlpOptions {
  ingest?: boolean | OtlpIngestOptions
}

const generatedIngestHandler = "nitro/otlp/ingest.mjs"
/** The default `observability.otlp.ingest.path`. */
export const defaultOtlpIngestPath = "/_vitehub/otlp"
const signals = ["traces", "logs", "metrics"]

function invalid(reason: string): never {
  throw viteHubErrorDiagnostics.VITE_HUB_OTLP_INGEST_INVALID({ reason })
}

function positiveInteger(name: string, value: number | undefined, max: number): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > max)) invalid(`${name} must be an integer from 1 to ${max}.`)
}

function resolveIngest(options: true | OtlpIngestOptions, root: string) {
  const { authorize, path = defaultOtlpIngestPath, ...settings } = options === true ? {} : options
  if (!path.startsWith("/") || path.endsWith("/") || path.startsWith("//")) invalid("path must start with one slash and not end with one.")
  if (settings.token !== undefined && !settings.token.trim()) invalid("token must be a non-empty string.")
  positiveInteger("maxBytes", settings.maxBytes, 64 * 1024 * 1024)
  positiveInteger("maxSpans", settings.maxSpans, 512)
  const authorizeFile = authorize === undefined ? undefined : resolve(root, authorize)
  if (authorizeFile && !existsSync(authorizeFile)) invalid(`the authorize file does not exist: ${authorizeFile}.`)
  return { authorizeFile, path, settings }
}

/**
 * `observability.otlp.ingest`: the routes `POST <base><path>/v1/traces`, `/v1/logs`, and `/v1/metrics`. The runtime
 * handler decides each request. See `console/runtime/server/otlp-ingest.ts`.
 */
export function otlpIngestVitePlugin(options: true | OtlpIngestOptions): Plugin & { config: (config: UserConfig) => Promise<void> } {
  return {
    name: "vite-hub/otlp-ingest",
    async config(config: UserConfig) {
      const projectRoot = Reflect.get(config, VITEHUB_PROJECT_ROOT)
      const root = typeof projectRoot === "string" ? resolve(projectRoot) : resolveViteHubProjectRoot(Reflect.get(config, "root") || process.cwd())
      const { authorizeFile, path, settings } = resolveIngest(options, root)
      const handler = resolve(root, viteHubNitroCodeDir(config), generatedIngestHandler)
      await writeFileIfChanged(handler, [
        `import { createOtlpIngestHandler } from "vite-hub/console/server"`,
        ...(authorizeFile ? [`import authorize from ${JSON.stringify(pathToFileURL(authorizeFile).href)}`] : []),
        "",
        `export default createOtlpIngestHandler({ ...${JSON.stringify(settings)}${authorizeFile ? ", authorize" : ""} })`,
        "",
      ].join("\n"))
      const { mount } = viteHubPageToolsBase(config)
      const kit = createNitroServerKit(Reflect.get(config, "nitro"))
      for (const signal of signals) kit.addHandler({ handler, method: "POST", route: `${mount}${path}/v1/${signal}` })
      addViteHubRouteBaseModule(kit, config)
      Reflect.set(config, "nitro", kit.config)
    },
  }
}
