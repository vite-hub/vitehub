import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"

import type { Plugin } from "vite"

/**
 * Render the Nitro plugin that logs unhandled request errors with their message, stack, status, and cause chain.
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
