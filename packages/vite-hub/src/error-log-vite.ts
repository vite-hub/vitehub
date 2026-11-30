import { generatedNitroErrorHandler, generatedNitroPlugin } from "./generated-nitro-plugin.ts"

import type { Plugin } from "vite"

/**
 * Render the Nitro plugin that logs unhandled request errors with their message, stack, status, code, fix, and cause chain.
 * h3 logs only the sanitized HTTPError, and Cloudflare Workers serialize it through toJSON(), which drops all of these.
 * The plugin leaves H3 logging in place. Errors that a route throws on purpose, such as a 401, are not logged by this hook.
 */
export function renderErrorLogNitroPlugin(): string {
  return [
    `import { normalizeRuntimeDiagnosticError } from "vite-hub/runtime"`,
    "",
    "export default function viteHubErrorLogPlugin(nitroApp) {",
    `  nitroApp.hooks.hook("error", (error, context) => {`,
    "    const status = Number(error?.status ?? error?.statusCode ?? 500)",
    "    if (error?.unhandled !== true && status < 500) return",
    "    const request = context?.event?.req",
    "    const url = request?.url ? new URL(request.url, \"http://localhost\") : undefined",
    "    const route = request ? `${request.method} ${url?.pathname ?? \"\"}` : (context?.tags ?? []).join(\",\") || \"server\"",
    "    const thrown = error?.unhandled === true && error.cause !== undefined ? error.cause : error",
    "    console.error(`[vitehub] Unhandled error in ${route}`, normalizeRuntimeDiagnosticError(thrown, { includeStack: true }))",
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
 */
export function renderResultErrorNitroHandler(): string {
  return [
    `import { isRuntimeDiagnostic, isViteHubError, toResponse } from "vite-hub/runtime"`,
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
    "  if (acceptsHtml(event.req.headers.get(\"accept\"))) {",
    "    if (prepared) varyOnAccept(prepared)",
    "    return",
    "  }",
    "  const response = toResponse(thrown)",
    "  if (prepared) {",
    "    for (const [name, value] of prepared) {",
    "      if (name !== \"set-cookie\" && !response.headers.has(name)) response.headers.set(name, value)",
    "    }",
    "    for (const cookie of prepared.getSetCookie()) response.headers.append(\"set-cookie\", cookie)",
    "  }",
    "  if (!response.headers.has(\"cache-control\")) response.headers.set(\"cache-control\", \"no-cache\")",
    "  varyOnAccept(response.headers)",
    "  if (import.meta.dev) return response",
    "  const { code } = await response.json()",
    "  return new Response(JSON.stringify({ code }), { headers: response.headers, status: response.status })",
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

/** Register the generated Nitro plugin that logs unhandled request errors with their cause chain. */
export function errorLogVitePlugin(): Plugin {
  return generatedNitroPlugin("vite-hub/error-log", "error-log.mjs", renderErrorLogNitroPlugin, { errorHandler: renderErrorLogNitroHandler })
}

/** Register the generated Nitro error handler that answers a thrown ViteHub error with its status and code. */
export function resultErrorVitePlugin(): Plugin {
  return generatedNitroErrorHandler("vite-hub/result-error", "result-error-handler.mjs", renderResultErrorNitroHandler)
}
