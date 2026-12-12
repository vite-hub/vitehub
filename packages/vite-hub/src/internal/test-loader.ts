import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as v from "valibot"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"

import type { LoadHook, ResolveHook } from "node:module"

const setupSpecifier = "vitehub-test:setup"
const virtualScheme = "vitehub-test-virtual:"

let server = ""

export function initialize(data: { server: string }): void {
  server = data.server
}

const nullableStringSchema = v.nullable(v.string())
const setupFilesSchema = v.array(v.string())

async function ask<T>(path: string, schema: v.GenericSchema<unknown, T>, query: Record<string, string | undefined> = {}): Promise<T> {
  const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const response = await fetch(`${server}/${path}?${params}`)
  if (!response.ok) throw viteHubErrorDiagnostics.VITE_HUB_TEST_SERVER_FAILED({ error: await response.text() })
  const payload: unknown = await response.json()
  const parsed = v.safeParse(schema, payload)
  if (!parsed.success) throw viteHubErrorDiagnostics.VITE_HUB_TEST_SERVER_FAILED({ error: `Invalid ${path} response from the ViteHub test server.` })
  return parsed.output
}

function importerId(parentURL: string | undefined): string | undefined {
  if (parentURL?.startsWith(virtualScheme)) return decodeURIComponent(parentURL.slice(virtualScheme.length))
  return parentURL?.startsWith("file:") ? fileURLToPath(parentURL) : undefined
}

async function resolveWithVite(specifier: string, parentURL: string | undefined) {
  const id = await ask("resolve", nullableStringSchema, { importer: importerId(parentURL), specifier })
  if (id === null) return undefined
  const file = isAbsolute(id) && existsSync(id.split("?")[0]!)
  return { shortCircuit: true, url: file ? pathToFileURL(id).href : `${virtualScheme}${encodeURIComponent(id)}` }
}

export const resolve: ResolveHook = async (specifier, context, nextResolve) => {
  if (specifier === setupSpecifier) return { shortCircuit: true, url: setupSpecifier }
  if (specifier.startsWith("#vitehub/") || specifier.startsWith("cloudflare:") || context.parentURL?.startsWith(virtualScheme)) {
    const resolved = await resolveWithVite(specifier, context.parentURL)
    if (resolved) return resolved
  }
  try {
    return await nextResolve(specifier, context)
  }
  catch (error) {
    const parent = importerId(context.parentURL)
    if (!parent || parent.includes("/node_modules/")) throw error
    const resolved = await resolveWithVite(specifier, context.parentURL)
    if (resolved) return resolved
    throw error
  }
}

export const load: LoadHook = async (url, context, nextLoad) => {
  if (url === setupSpecifier) {
    const files = await ask("setup", setupFilesSchema)
    return { format: "module", shortCircuit: true, source: files.map(file => `import ${JSON.stringify(file)}\n`).join("") }
  }
  if (!url.startsWith(virtualScheme)) return await nextLoad(url, context)
  const id = decodeURIComponent(url.slice(virtualScheme.length))
  const source = await ask("load", nullableStringSchema, { id })
  if (source === null) throw viteHubErrorDiagnostics.VITE_HUB_TEST_MODULE_NOT_LOADED({ id })
  return { format: "module", shortCircuit: true, source }
}
