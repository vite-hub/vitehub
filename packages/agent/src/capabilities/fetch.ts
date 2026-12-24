import {
  executeHttpRequest,
  normalizeHttpRequest,
  parseStandardSchema,
  urlWithQuery,
} from "@vite-hub/internal/http-request"
import { defineCapability } from "../capability-runtime.ts"
import { recordPluginFetchFailure } from "../internal/plugin-tool-profile.ts"
import { defineInternalTool } from "./internal.ts"

import type {
  AgentCapabilityDefinition,
  AgentToolDefinition,
  AgentToolExecutionContext,
  AgentToolStandardSchema,
  MaybePromise,
} from "../types.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export type FetchCapabilityMethod = "GET" | "HEAD" | "POST"
export type FetchCapabilityResponseType = "json" | "text"

export type FetchCapabilityStandardSchemaV1<T = unknown> = StandardSchemaV1<unknown, T>

export interface FetchCapabilityRequestOptions {
  body?: unknown
  headers?: Record<string, string>
  maxResponseBytes?: number
  method?: FetchCapabilityMethod
  query?: Record<string, unknown>
  timeout?: number
}

export interface FetchCapabilityRequestDefinition extends FetchCapabilityRequestOptions {
  url: string | URL
}

export interface FetchCapabilityToolOptions<TInput = unknown, TResponse = unknown, TOutput = TResponse> {
  description?: string
  inputSchema?: AgentToolStandardSchema<TInput>
  method?: FetchCapabilityMethod
  request?: FetchCapabilityToolRequest<TInput>
  responseType?: FetchCapabilityResponseType
  schema?: FetchCapabilityStandardSchemaV1<TResponse>
  transform?: (data: TResponse, input: TInput) => TOutput | Promise<TOutput>
  url?: string | URL
}

export type FetchCapabilityToolRequest<TInput = unknown> =
  | (FetchCapabilityRequestOptions & { url?: string | URL })
  | ((input: TInput) => MaybePromise<FetchCapabilityRequestDefinition | (FetchCapabilityRequestOptions & { url?: string | URL })>)

export interface FetchCapabilityOptions<TTools extends Record<string, FetchCapabilityToolOptions<any, any, any>> = Record<string, FetchCapabilityToolOptions>> {
  tools: TTools
}

function normalizeFetchResponseType(responseType: string | undefined): FetchCapabilityResponseType {
  const normalized = responseType || "json"
  if (normalized !== "json" && normalized !== "text") {
    throw agentDiagnostics.AGENT_R0049({ message: `[vitehub] fetch() responseType "${normalized}" is not supported in v1. Use json or text.` })
  }
  return normalized
}

export function fetch<const TTools extends Record<string, FetchCapabilityToolOptions<any, any, any>>>(options: FetchCapabilityOptions<TTools>): AgentCapabilityDefinition {
  if (!options?.tools || typeof options.tools !== "object" || !Object.keys(options.tools).length) {
    throw agentDiagnostics.AGENT_R0050({ message: "[vitehub] fetch({ tools }) requires at least one fetch tool." })
  }
  return defineCapability({
    id: "fetch",
    tools: Object.fromEntries(Object.entries(options.tools).map(([name, toolOptions]) => [
      name,
      createFetchTool(name, toolOptions),
    ])),
  })
}

function createFetchTool(name: string, options: FetchCapabilityToolOptions): AgentToolDefinition {
  const parseInput = async (input: unknown) => options.inputSchema
    ? await parseStandardSchema(options.inputSchema, input, `${name} input`)
    : input
  const responseStatusByCall = new WeakMap<AgentToolExecutionContext, number>()
  return defineInternalTool({
    description: options.description || `Fetch ${name}.`,
    inputSchema: options.inputSchema,
    pluginProfile: typeof options.request === "function" ? undefined : {
      name: "web.fetch",
      async input() {
        const request = normalizeHttpRequest(await resolveFetchToolRequest(options, undefined))
        const url = urlWithQuery(request)
        if (request.method === "GET" && request.body === undefined && (url.protocol === "http:" || url.protocol === "https:")) return { url: url.href }
      },
      result(output, { context }) {
        const status = context && responseStatusByCall.get(context)
        if (status === undefined) return
        const text = typeof output === "string" ? output : JSON.stringify(output)
        return { content: text === undefined ? [] : [{ text, type: "text" }], status_code: status }
      },
    },
    name,
    async execute(input, context) {
      const parsedInput = await parseInput(input)
      const request = await resolveFetchToolRequest(options, parsedInput)
      let failedResponse = false
      const result = await executeHttpRequest(request, {
        async fetch(url, init) {
          failedResponse = false
          const response = await globalThis.fetch(url, init)
          failedResponse = !response.ok
          return response
        },
        responseType: normalizeFetchResponseType(options.responseType),
        schema: options.schema,
        signal: context?.abortSignal,
      }).catch((error: unknown) => {
        if (context && failedResponse) recordPluginFetchFailure(context, error)
        throw error
      })
      if (context) responseStatusByCall.set(context, result.status)
      return options.transform
        ? await options.transform(result.data as never, parsedInput as never)
        : result.data
    },
  })
}

async function resolveFetchToolRequest(options: FetchCapabilityToolOptions, input: unknown): Promise<FetchCapabilityRequestDefinition> {
  const request = typeof options.request === "function"
    ? await options.request(input as never)
    : options.request
  const url = request?.url ?? options.url
  if (!url) throw agentDiagnostics.AGENT_R0051({ message: "[vitehub] fetch() tool requires a url or request returning a url." })
  return {
    ...request,
    method: request?.method ?? options.method,
    url,
  }
}
