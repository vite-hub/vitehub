import { createOperationRegistry } from "@vite-hub/internal/operations"
import { onTestFinished, vi } from "vitest"

import { operationRpcRequest, operationRpcResponse } from "../../../internal/test-utils/operation-rpc.ts"
import { runContentCli } from "../../src/cli.ts"
import { contentOperations } from "../../src/operations.ts"

import type { OperationAccess, OperationDefinition } from "@vite-hub/internal/operations"

export interface ContentCliOutput {
  code: number
  stderr: string
  stdout: string
}

export interface ContentRpcOptions {
  access?: OperationAccess
  development?: boolean
  operations?: readonly OperationDefinition[]
  surface?: "cli" | "http"
}

export interface ContentCliInvokeOptions {
  consoleRoute?: Parameters<typeof runContentCli>[1]["consoleRoute"]
  cwd?: string
  env?: NodeJS.ProcessEnv
  fetch?: typeof globalThis.fetch
  rootDir?: string
}

export function createOutputStream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
      return true
    },
  }
}

export function createContentRpcFetch(content: unknown, options: ContentRpcOptions = {}) {
  const registry = createOperationRegistry([{ operations: options.operations ?? contentOperations }])
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module"))
  })
  const surface = options.surface ?? "cli"
  const access = options.access ?? { mode: surface === "cli" ? "local" : "open", sections: "all" }
  const development = options.development ?? true
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(url, init?.body)
    const result = await registry.call(operation, input, {
      app: { access, development, ...(surface === "cli" ? { surface } : {}), user: null },
      caller: "http",
    })
    return operationRpcResponse(url, result)
  })
}

export async function invokeContentCli(args: string[], options: ContentCliInvokeOptions = {}): Promise<ContentCliOutput> {
  const stdout = createOutputStream()
  const stderr = createOutputStream()
  const code = await runContentCli(
    args,
    {
      ...(options.consoleRoute ? { consoleRoute: options.consoleRoute } : {}),
      cwd: options.cwd ?? "/app",
      env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173", ...options.env },
      rootDir: options.rootDir ?? "/app",
      stderr,
      stdout,
    },
    options.fetch ? { fetch: options.fetch } : {},
  )
  return { code, stderr: stderr.output(), stdout: stdout.output() }
}

export function createContentCli(content: unknown, options: ContentRpcOptions & Omit<ContentCliInvokeOptions, "fetch"> = {}) {
  const fetch = createContentRpcFetch(content, options)
  const run = (...args: string[]) => invokeContentCli(args, { ...options, fetch })
  return { fetch, run }
}
