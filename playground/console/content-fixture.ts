import { glob, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { createClient } from "@libsql/client"
import { bindConsoleContentAccess, readViteHubConsoleActionFailure } from "@vite-hub/internal/console"
import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { drizzle } from "drizzle-orm/libsql"

import { createDriver } from "../../packages/blob/src/drivers/fs.ts"
import { createBlobStorage } from "../../packages/blob/src/storage.ts"
import { parseDocumentFile } from "../../packages/content/src/documents.ts"
import { createContentConsoleActions } from "../../packages/content/src/runtime/console.ts"
import { contentStoreDefaultWorkspace } from "../../packages/content/src/store-options.ts"
import { consoleDocumentActionNames } from "../../packages/vite-hub/src/console/runtime/server/limits.ts"

import type { AnyContentCollection, ContentDocumentsRuntime } from "../../packages/content/src/index.ts"
import type { ConsoleRpcResult } from "../../packages/vite-hub/src/console/runtime/rpc.ts"
import type { ConsoleDocumentActions } from "../../packages/vite-hub/src/console/runtime/server/documents.ts"

const entry = resolve(process.env.VITEHUB_PLAYGROUND_CONTENT ?? join(import.meta.dirname, "../content/server/content.ts"))
const files = resolve(process.env.VITEHUB_PLAYGROUND_CONTENT_FILES ?? join(import.meta.dirname, "content"))
const tables = ["../../packages/workspace/test/fixtures/history.sql", "../../packages/content/test/fixtures/sessions.sql"]

const cmsAdmin = { email: "ada@example.com", id: "playground", name: "Ada", role: "admin" }
bindConsoleContentAccess(cmsAdmin, "write")
const context = { user: cmsAdmin }

async function store(workspace: string) {
  const client = createClient({ url: ":memory:" })
  for (const file of tables) await client.executeMultiple(await readFile(new URL(file, import.meta.url), "utf8"))
  const database = drizzle({ client })
  const blob = createBlobStorage(createDriver({ driver: "fs", base: await mkdtemp(join(tmpdir(), "vitehub-playground-content-")) }))
  registerWorkspace(workspace, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace }) })
}

function documentId(collection: AnyContentCollection, pattern: string, path: string): string {
  if (collection.kind === "singleton") return collection.id
  const fixedFolders = pattern.slice(0, pattern.search(/[*{]/)).replace(/[^/]*$/, "")
  return path.slice(fixedFolders.length, path.length - extname(path).length)
}

async function seed(content: ContentDocumentsRuntime) {
  for (const collection of content.collections()) {
    const locales = collection.kind === "documents" && collection.locales ? collection.locales : [undefined]
    const globsOfOneLocale = collection.paths.length / locales.length
    for (const [index, pattern] of collection.paths.entries()) {
      const locale = locales[Math.floor(index / globsOfOneLocale)]
      for (const path of (await Array.fromAsync(glob(pattern, { cwd: files }))).toSorted()) {
        const parsed = parseDocumentFile(await readFile(join(files, path), "utf8"), collection.format)
        if ("issues" in parsed) throw new Error(`${path} is not a valid ${collection.format} document.`)
        await collection.save(documentId(collection, pattern, path), { body: parsed.body, data: parsed.frontmatter }, locale ? { locale } : {})
      }
    }
  }
  await content.publish()
}

async function load(): Promise<ConsoleDocumentActions> {
  const workspaceLiteral = /\bworkspace:\s*["'`]([\w./-]+)["'`]/.exec(await readFile(entry, "utf8"))?.[1]
  await store(workspaceLiteral ?? contentStoreDefaultWorkspace)
  const module: { default: ContentDocumentsRuntime } = await import(/* @vite-ignore */ pathToFileURL(entry).href)
  await seed(module.default)
  // SAFETY: The Console host calls owner actions with this type too, and each Content action validates its own input.
  return createContentConsoleActions(module) as ConsoleDocumentActions
}

let actions: Promise<ConsoleDocumentActions> | undefined

export async function contentFixture(operation: string, input: Record<string, unknown>): Promise<ConsoleRpcResult | undefined> {
  const action = consoleDocumentActionNames.find(name => name === input.action)
  if (operation === "content.head") return { ok: true, value: { heads: [] } }
  if (operation !== "definitions.list" && operation !== "documents.action") return undefined
  try {
    const content = await (actions ??= load())
    if (operation === "definitions.list") {
      const [collections, setup] = await Promise.all([content.collections(context), content.setup?.(context)])
      return { ok: true, value: { collections, kind: "document-editor", section: "content", ...(setup ? { setup } : {}) } }
    }
    if (!action) return { code: "CONSOLE_REQUEST_INVALID", message: "A valid document action is required.", ok: false, status: 400 }
    return { ok: true, value: await content[action](input.body, context) ?? null }
  }
  catch (error) {
    const failure = readViteHubConsoleActionFailure(error)
    if (!failure) throw error
    return { ...failure, ok: false }
  }
}
