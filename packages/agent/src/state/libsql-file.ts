import { mkdir, realpath } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createWasmSqliteClient } from "@vite-hub/internal/runtime/sqlite-wasm"
import { isWebContainer } from "@vite-hub/web-container/env"

import { startWalCheckpointer } from "../internal/sqlite-wal-checkpointer.ts"

export interface LibsqlFile {
  key: string
  wasm?: () => ReturnType<typeof createWasmSqliteClient>
  startCheckpoints(): ReturnType<typeof startWalCheckpointer>
}

function libsqlFilePath(url: string): string | undefined {
  const path = /^file:\/\//i.test(url)
    ? fileURLToPath(url)
    : decodeURIComponent(url.slice(5).split(/[?#]/, 1)[0]!)
  if (path === ":memory:" || /[?&]mode=memory(?:&|$)/.test(url)) return
  return resolve(path)
}

export async function prepareLibsqlFile(url: string): Promise<LibsqlFile | undefined> {
  const path = libsqlFilePath(url)
  if (!path) return
  await mkdir(dirname(path), { recursive: true })
  const key = await realpath(path).catch(async () => join(await realpath(dirname(path)), basename(path)))
  return { key, startCheckpoints: () => startWalCheckpointer(key), ...(isWebContainer() ? { wasm: () => createWasmSqliteClient({ url }) } : {}) }
}
