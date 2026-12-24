import { ownModule } from "@vite-hub/internal/build/paths"
import { VITEHUB_NUXT_HINTS } from "@vite-hub/internal/hints"

import { generatedNitroErrorHandler, generatedNitroPlugin, type GeneratedNitroContext } from "./generated-nitro-plugin.ts"

import type { Plugin } from "vite"

/** Where the generated Nitro modules build the dev error report, or undefined when they do not build one. */
export interface ErrorReportTarget {
  /** The `error-report` module of vite-hub. */
  module: string
  /** The directory that report paths are relative to. */
  cwd: string
  /** Answer a request that accepts HTML with the report page. Nuxt keeps its own error page. */
  page: boolean
}

function errorReportTarget(enabled: boolean, { env, config, projectRoot, nitro }: GeneratedNitroContext): ErrorReportTarget | undefined {
  if (!enabled || env.command !== "serve") return
  if ((nitro?.options.devServer.runner || process.env.NITRO_DEV_RUNNER) === "miniflare") return
  return { module: ownModule(import.meta.url, "error-report"), cwd: projectRoot, page: !Reflect.get(config, VITEHUB_NUXT_HINTS) }
}

function reportImport(report: ErrorReportTarget, names: string[]): string[] {
  return [`import { ${names.join(", ")} } from ${JSON.stringify(report.module)}`, `const cwd = ${JSON.stringify(report.cwd)}`]
}

/**
 * Render the Nitro plugin that logs unhandled request errors as text: the code, why, fix, docs, status, and request ID, the stack
 * frames, and the cause chain.
 * h3 logs only the sanitized HTTPError, and Cloudflare Workers serialize it through toJSON(), which drops all of these.
 * The plugin leaves H3 logging in place. Errors that a route throws on purpose, such as a 401, are not logged by this hook.
 * With a `report`, `vite dev` prints the error report as terminal text, with the source lines of the failing frame.
 */
export function renderErrorLogNitroPlugin(report?: ErrorReportTarget): string {
  return [
    ...report
      ? reportImport(report, ["createErrorReport", "renderAnsi"])
      : [
          `import { formatRuntimeDiagnosticError, normalizeRuntimeDiagnosticError } from "vite-hub/runtime"`,
          "",
          "function describe(error) {",
          "  const lines = []",
          "  for (let current = error, depth = 0; current !== undefined && depth < 5; current = current?.cause, depth++) {",
          "    const info = normalizeRuntimeDiagnosticError(current, { includeStack: depth === 0, maxDepth: 0 })",
          "    lines.push(`${depth === 0 ? \"\" : \"Caused by: \"}${formatRuntimeDiagnosticError(current)}`)",
          "    const status = info.status ?? info.statusCode",
          "    if (status !== undefined) lines.push(`status: ${status}`)",
          "    if (info.requestId) lines.push(`requestId: ${info.requestId}`)",
          "    if (depth === 0) lines.push(...info.stack?.split(\"\\n\").filter(line => line.trimStart().startsWith(\"at \")) ?? [])",
          "  }",
          "  return lines.join(\"\\n\")",
          "}",
        ],
    "",
    "export default function viteHubErrorLogPlugin(nitroApp) {",
    `  nitroApp.hooks.hook("error", (error, context) => {`,
    "    const status = Number(error?.status ?? error?.statusCode ?? 500)",
    "    if (error?.unhandled !== true && status < 500) return",
    "    const request = context?.event?.req",
    "    const url = request?.url ? new URL(request.url, \"http://localhost\") : undefined",
    "    const route = request ? `${request.method} ${url?.pathname ?? \"\"}` : (context?.tags ?? []).join(\",\") || \"server\"",
    "    const thrown = error?.unhandled === true && error.cause !== undefined ? error.cause : error",
    report
      ? "    return createErrorReport(thrown, { cwd }).then(report => console.error(`[vitehub] Unhandled error in ${route}\\n${renderAnsi(report, { cwd })}`))"
      : "    console.error(`[vitehub] Unhandled error in ${route}\\n${describe(thrown)}`)",
    "  })",
    "}",
    "",
  ].join("\n")
}

/**
 * Render the Nitro error handler that answers a thrown ViteHub error, such as the `ResultError` of `[error] = await kv.get()`.
 * It answers the status and body of `toResponse(error)`: `{ code, why, fix }` in development and `{ code }` in production.
 * h3 keeps a status and a message only for an `HTTPError`, so without it the client gets a bare 500.
 * A request that accepts HTML goes on to the framework's error page.
 * With a `report`, the development answer adds the serialized error report as `report`, and with `report.page` a
 * request that accepts HTML gets the report page.
 */
export function renderResultErrorNitroHandler(report?: ErrorReportTarget): string {
  return [
    `import { isRuntimeDiagnostic, isViteHubError, toResponse } from "vite-hub/runtime"`,
    ...report ? reportImport(report, ["createErrorReport", ...report.page ? ["renderPage"] : [], "serializeReport"]) : [],
    "",
    `const nuxtLegacyError = Symbol.for("nuxt.compat.h3v1.error")`,
    `const nuxtExplicitCause = Symbol.for("nuxt.compat.h3v1.cause")`,
    "",
    "function acceptsHtml(accept) {",
    String.raw`  return accept?.replace(/"(?:[^"\\]|\\.)*"/g, '""').split(",").some(range => {`,
    "    const [type, ...params] = range.split(\";\")",
    "    if (type.trim().toLowerCase() !== \"text/html\") return false",
    String.raw`    const quality = params.map(param => /^\s*q\s*=\s*(.*)$/i.exec(param)).find(Boolean)`,
    "    return !quality || Number(quality[1]) > 0",
    "  })",
    "}",
    "",
    "function varyOnAccept(headers) {",
    "  const fields = headers.get(\"vary\")?.toLowerCase().split(\",\").map(field => field.trim())",
    "  if (!fields?.includes(\"accept\") && !fields?.includes(\"*\")) headers.append(\"vary\", \"Accept\")",
    "}",
    "",
    "function thrownError(error) {",
    "  const cause = error?.cause",
    "  if (error?.[nuxtExplicitCause]) return error",
    "  if (error?.unhandled === true && cause !== undefined) {",
    "    if (error.name === \"HTTPError\" && error.status === 500 && cause?.status === 500 && cause.unhandled === true) return cause.cause",
    "    return cause",
    "  }",
    "  if (error?.[nuxtLegacyError] && error.message === \"Server Error\" && typeof cause?.status === \"number\" && cause.status === error.status) return cause",
    "  return error",
    "}",
    "",
    "export default async function viteHubResultErrorHandler(error, event) {",
    "  const thrown = thrownError(error)",
    "  if (!isRuntimeDiagnostic(thrown) && !((Error.isError?.(thrown) ?? thrown instanceof Error) && isViteHubError(thrown))) return",
    "  const prepared = event.res?.errHeaders",
    ...report?.page
      ? ["  const html = acceptsHtml(event.req.headers.get(\"accept\"))"]
      : [
          "  if (acceptsHtml(event.req.headers.get(\"accept\"))) {",
          "    if (prepared) varyOnAccept(prepared)",
          "    return",
          "  }",
        ],
    "  const response = toResponse(thrown)",
    "  if (prepared) {",
    "    for (const [name, value] of prepared) {",
    "      if (name !== \"set-cookie\" && !response.headers.has(name)) response.headers.set(name, value)",
    "    }",
    "    for (const cookie of prepared.getSetCookie()) response.headers.append(\"set-cookie\", cookie)",
    "  }",
    "  if (!response.headers.has(\"cache-control\")) response.headers.set(\"cache-control\", \"no-cache\")",
    "  varyOnAccept(response.headers)",
    ...report
      ? [
          "  const report = await createErrorReport(thrown, { cwd })",
          ...report.page
            ? [
                "  if (html) {",
                "    response.headers.set(\"content-type\", \"text/html; charset=utf-8\")",
                "    return new Response(renderPage(report, { cwd }), { headers: response.headers, status: response.status })",
                "  }",
              ]
            : [],
          "  const body = { ...await response.json(), report: serializeReport(report, { cwd }) }",
          "  return new Response(JSON.stringify(body), { headers: response.headers, status: response.status })",
        ]
      : [
          "  if (import.meta.dev) return response",
          "  const { code } = await response.json()",
          "  return new Response(JSON.stringify({ code }), { headers: response.headers, status: response.status })",
        ],
    "}",
    "",
  ].join("\n")
}

/**
 * Render the Nitro error handler that answers with Nitro's default response but does not log it again.
 * In development, Nitro's default handler also logs every unhandled error as `[request error]`.
 */
export function renderErrorLogNitroHandler(): string {
  return [
    "export default async function viteHubErrorLogHandler(error, event, { defaultHandler }) {",
    "  const response = await defaultHandler(error, event, { silent: true })",
    "  return new Response(typeof response.body === \"string\" ? response.body : JSON.stringify(response.body, null, 2), response)",
    "}",
    "",
  ].join("\n")
}

/**
 * Register the generated Nitro plugin that logs unhandled request errors with their cause chain. With `errorReport`,
 * `vite dev` prints the error report.
 */
export function errorLogVitePlugin(errorReport: boolean): Plugin {
  return generatedNitroPlugin("vite-hub/error-log", "error-log.mjs", context => renderErrorLogNitroPlugin(errorReportTarget(errorReport, context)), { errorHandler: renderErrorLogNitroHandler, renderOnBuild: errorReport })
}

/**
 * Register the generated Nitro error handler that answers a thrown ViteHub error with its status and code. With
 * `errorReport`, `vite dev` adds the error report to the answer.
 */
export function resultErrorVitePlugin(errorReport: boolean): Plugin {
  return generatedNitroErrorHandler("vite-hub/result-error", "result-error-handler.mjs", context => renderResultErrorNitroHandler(errorReportTarget(errorReport, context)), errorReport)
}
