import { runConnectionsCli } from "../../src/cli.ts"
import { createConnectionsHandler } from "../../src/http.ts"
import { createTestRuntime } from "../helpers.ts"

import type { ConnectionsHandler, ConnectionsHandlerOptions } from "../../src/http.ts"
import type { ConnectionsRuntime } from "../../src/runtime.ts"
import type { TestRuntime } from "../helpers.ts"

export const TEST_ORIGIN = "http://localhost:5173"
export const TEST_BASE_PATH = "/_vitehub/connections"

export function postAction(
  body: unknown,
  options: {
    basePath?: string
    headers?: Record<string, string>
    origin?: string
    requestOrigin?: string
  } = {},
): Request {
  const requestOrigin = options.requestOrigin ?? options.origin ?? TEST_ORIGIN
  const headerOrigin = options.origin ?? requestOrigin
  const basePath = options.basePath ?? TEST_BASE_PATH
  return new Request(`${requestOrigin}${basePath}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: headerOrigin, ...options.headers },
    method: "POST",
  })
}

export function connectRequest(
  name = "mail",
  options: {
    basePath?: string
    headers?: Record<string, string>
    origin?: string
    query?: string
  } = {},
): Request {
  const origin = options.origin ?? TEST_ORIGIN
  const basePath = options.basePath ?? TEST_BASE_PATH
  const query = options.query ?? ""
  return new Request(`${origin}${basePath}/connect/${name}${query}`, options.headers ? { headers: options.headers } : undefined)
}

export function callbackRequest(
  state: string,
  options: {
    basePath?: string
    code?: string | null
    cookie?: string | null
    error?: string
    extraQuery?: string
    origin?: string
  } = {},
): Request {
  const origin = options.origin ?? TEST_ORIGIN
  const basePath = options.basePath ?? TEST_BASE_PATH
  const params = new URLSearchParams()
  if (options.error) params.set("error", options.error)
  else if (options.code !== null) params.set("code", options.code ?? "code-1")
  if (state) params.set("state", state)
  const query = options.extraQuery ? `${params.toString()}&${options.extraQuery}` : params.toString()
  const cookie = options.cookie === undefined ? `vitehub_connection_state=${state}` : options.cookie
  return new Request(`${origin}${basePath}/callback?${query}`, cookie === null ? undefined : { headers: { cookie } })
}

export function createTestHandler(
  options: Partial<ConnectionsHandlerOptions> & { test?: TestRuntime } = {},
) {
  const { test: provided, ...rest } = options
  const test = provided ?? createTestRuntime()
  const handler = createConnectionsHandler({
    actor: () => "user:local",
    runtime: () => test.runtime,
    ...rest,
  })
  return { handler, test }
}

function createCliOutput(env: Record<string, string> = {}, rootDir?: string) {
  const output = { stderr: "", stdout: "" }
  const context = {
    env,
    ...(rootDir ? { rootDir } : {}),
    stderr: { write: (chunk: string | Uint8Array) => (output.stderr += String(chunk)) },
    stdout: { write: (chunk: string | Uint8Array) => (output.stdout += String(chunk)) },
  }
  return { context, output }
}

export function createCliHarness(options: {
  actor?: ConnectionsHandlerOptions["actor"]
  env?: Record<string, string>
  fetch?: typeof fetch
  handler?: ConnectionsHandler
  openBrowser?: Parameters<typeof runConnectionsCli>[3] extends infer O ? O extends { openBrowser?: infer B } ? B : never : never
  rootDir?: string
  runtime?: ConnectionsRuntime | (() => ConnectionsRuntime)
  stdin?: AsyncIterable<string> & { isTTY?: boolean }
  timeout?: number
  url?: string
} = {}) {
  const { context, output } = createCliOutput(options.env, options.rootDir)
  const requests: RequestInit[] = []
  const handler = options.handler ?? (options.runtime
    ? createConnectionsHandler({
        actor: options.actor ?? (() => "user:local"),
        runtime: typeof options.runtime === "function" ? options.runtime : () => options.runtime as ConnectionsRuntime,
      })
    : undefined)
  const fetcher: typeof fetch | undefined = options.fetch ?? (handler
    ? async (input, init) => {
        requests.push(init ?? {})
        return await handler.fetch(new Request(input, init))
      }
    : undefined)
  const defaultUrl = options.url ?? TEST_ORIGIN
  const run = (command: string, args: string[] = []) => {
    const withUrl = options.url === "" || args.includes("--url") ? args : [...args, "--url", defaultUrl]
    return runConnectionsCli(command, withUrl, context, {
      ...(fetcher ? { fetch: fetcher } : {}),
      ...(options.openBrowser !== undefined ? { openBrowser: options.openBrowser } : {}),
      ...(options.stdin ? { stdin: options.stdin } : {}),
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    })
  }
  return { context, fetcher, output, requests, run }
}
