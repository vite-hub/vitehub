import type { AgentToolSet } from "../../types.ts"
import type {
  WebReadToolInput,
  WebSearchProviderInput,
  WebSearchResult,
  WebSearchToolInput,
} from "./types.ts"
import { resolveWebSearchProvider } from "./credentials.ts"
import { agentDiagnostics } from "../../agent-diagnostics.ts"

type WebPackage = typeof import("@agntn/web")
type WebModule = Pick<WebPackage, "createSearchProvider" | "readUrl"> & Partial<Pick<WebPackage, "readUrlDetailed">>

interface WebSearchOptions {
  excludeDomains?: string[]
  includeDomains?: string[]
  maxResults?: number
}

const searchInputKeys = new Set([
  "excludeDomains",
  "includeDomains",
  "maxResults",
  "query",
])

const readInputKeys = new Set([
  "maxTokens",
  "url",
])

function assertKnownInput(input: Record<string, unknown>, allowed: Set<string>, toolName: string) {
  const unsupported = Object.keys(input).filter(key => !allowed.has(key))
  if (unsupported.length) {
    throw agentDiagnostics.AGENT_R0272({ message: `[vitehub] ${toolName} does not support option${unsupported.length === 1 ? "" : "s"}: ${unsupported.join(", ")}.` })
  }
}

function requireObject(input: unknown, toolName: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw agentDiagnostics.AGENT_R0273({ message: `[vitehub] ${toolName} input must be an object.` })
  }
  return input as Record<string, unknown>
}

async function loadWeb(): Promise<WebModule> {
  try {
    const specifier = "@agntn/web"
    // SAFETY: The variable specifier keeps the optional package out of bundles and resolves @agntn/web, whose declarations type WebModule.
    return await import(/* @vite-ignore */ specifier) as WebModule
  }
  catch (error) {
    throw agentDiagnostics.AGENT_R0274({ message: "[vitehub] webSearch({ mode: \"tool\" }) requires @agntn/web to be installed by the application. Install @agntn/web@^0.9.1 on Node.js 26 or newer, or use webSearch({ mode: \"model\" }).", cause: error })
  }
}

function normalizeSearchInput(input: unknown): { options: WebSearchOptions, query: string } {
  const value = requireObject(input, "web_search") as WebSearchToolInput & Record<string, unknown>
  assertKnownInput(value, searchInputKeys, "web_search")
  if (typeof value.query !== "string" || !value.query.trim()) {
    throw agentDiagnostics.AGENT_R0275({ message: "[vitehub] web_search requires a non-empty query." })
  }
  return {
    options: {
      excludeDomains: value.excludeDomains,
      includeDomains: value.includeDomains,
      maxResults: value.maxResults,
    },
    query: value.query,
  }
}

function normalizeReadInput(input: unknown): WebReadToolInput {
  const value = requireObject(input, "web_read") as WebReadToolInput & Record<string, unknown>
  assertKnownInput(value, readInputKeys, "web_read")
  if (typeof value.url !== "string" || !value.url.trim()) {
    throw agentDiagnostics.AGENT_R0276({ message: "[vitehub] web_read requires a non-empty url." })
  }
  return value
}

export function createWebSearchToolSet(provider: WebSearchProviderInput): AgentToolSet {
  const resolvedProvider = resolveWebSearchProvider(provider)
  let web: Promise<WebModule> | undefined

  return {
    web_read: {
      description: "Read a web page by URL and return normalized Markdown or text.",
      pluginProfile: { name: "web.fetch", input: input => ({ url: new URL(normalizeReadInput(input).url).href }) },
      name: "web_read",
      replay: "safe",
      async execute(input) {
        const value = normalizeReadInput(input)
        web ||= loadWeb()
        const { readUrl, readUrlDetailed } = await web
        const options = {
          format: "markdown",
          maxTokens: value.maxTokens,
        } as const
        if (!readUrlDetailed || value.maxTokens === undefined) return await readUrl(value.url, options)

        const { ignoredOptions, provider, result } = await readUrlDetailed(value.url, options)
        if (ignoredOptions?.includes("maxTokens")) {
          throw agentDiagnostics.AGENT_R0272({ message: `[vitehub] web_read: ${provider} does not support maxTokens.` })
        }
        return result
      },
    },
    web_search: {
      description: "Search the web with the configured provider.",
      pluginProfile: {
        name: "web.search",
        input: input => ({ queries: [normalizeSearchInput(input).query] }),
        result(output) {
          // SAFETY: `result` receives what `execute` returned, the `WebSearchResult[]` of `searchProvider.search()`.
          const results = output as WebSearchResult[]
          return { items: results.map(({ snippet, title, url }) => ({ title, url, ...(typeof snippet === "string" ? { snippet } : {}) })) }
        },
      },
      name: "web_search",
      replay: "safe",
      async execute(input) {
        const { options, query } = normalizeSearchInput(input)
        web ||= loadWeb()
        const { createSearchProvider } = await web
        const searchProvider = await createSearchProvider(resolvedProvider.name, {
          apiKey: resolvedProvider.apiKey,
          baseURL: resolvedProvider.baseURL,
        })
        return await searchProvider.search(query, options)
      },
    },
  }
}
