import { desc, eq } from "drizzle-orm"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineSearch, MAX_QUERY_WORDS, searchErrors, snippetParts, useSearch } from "@vite-hub/search"
import { searchOperations } from "@vite-hub/search/operations"
import { installSearch, listSearchIndexes, rebuildSearch, testSearch } from "@vite-hub/search/runtime"
import { discoverSearchIndexes, hubSearch, searchConsoleSection, usesSearch } from "@vite-hub/search/vite"

import type { SearchDefinition, SearchIndex, SearchRebuildResult, SearchRow, SearchStatement } from "@vite-hub/search"
import type { LibSQLDatabase } from "drizzle-orm/libsql"
import type { Plugin } from "vite"

const posts = sqliteTable("posts", { id: text("id").primaryKey(), title: text("title").notNull(), body: text("body").notNull() })

const definition = defineSearch({
  fields: ["title", "body"],
  rows: async ({ after, limit }) => [{ id: after ?? "1", title: "Block editor", body: `${limit}` }],
})

declare module "@vite-hub/search" {
  interface SearchRegister {
    dialect: "sqlite"
    indexes: { posts: typeof definition }
  }
}

export const typed: SearchDefinition<readonly ["title", "body"]> = definition
export const row: SearchRow<readonly ["title", "body"]> = { id: "1", title: "Block editor", body: null }

export async function write(db: LibSQLDatabase): Promise<void> {
  installSearch({ indexes: { posts: definition }, useDatabase: () => db })
  const index: SearchIndex<readonly ["title", "body"]> = useSearch("posts")
  const statements: SearchStatement[] = index.put({ id: "1", title: "Block editor" })
  await db.batch([db.insert(posts).values({ id: "1", title: "Block editor", body: "" }), ...statements])
  await db.batch([db.delete(posts).where(eq(posts.id, "1")), ...index.remove(["1"])])
}

export async function find(db: LibSQLDatabase): Promise<Array<{ title: string, snippet: string, score: number }>> {
  const match = useSearch("posts").match("block edi")
  return await db.select({ title: posts.title, snippet: match.snippet, score: match.score })
    .from(posts)
    .innerJoin(match, eq(match.id, posts.id))
    .orderBy(desc(match.score))
}

export async function operate(): Promise<SearchRebuildResult | undefined> {
  await listSearchIndexes()
  await testSearch("posts", "block")
  const [, result] = await rebuildSearch("posts")
  return result
}

export const parts: boolean[] = snippetParts("a").map(part => part.match)
export const words: number = MAX_QUERY_WORDS
export const operations: number = searchOperations.length
export const plugin: Plugin = hubSearch({ database: true })
export const uses: boolean = usesSearch({ projectRoot: "." })
export const found: string[] = discoverSearchIndexes(".").map(index => index.name)
export const section: string = searchConsoleSection.id
export const code: string = searchErrors.SEARCH_INDEX_UNKNOWN({ index: "x" }).code
