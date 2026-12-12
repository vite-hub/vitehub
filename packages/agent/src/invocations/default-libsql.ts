import { isWebContainer } from "@vite-hub/web-container/env"

import { createFileBackedWasmJournalStore, createLibsqlAgentInvocationStore, createOwnedLibsqlClientAsync } from "./sqlite.ts"
import type { LibsqlAgentInvocationStoreOptions } from "./sqlite.ts"

import type { Client } from "@libsql/client"
import type { AgentInvocationStore } from "../invocations.ts"
import type { AgentRetentionPolicy } from "../retention.ts"

export interface DefaultAgentInvocationsLibsqlLocation {
  authToken?: string
  /** The local journal file. Its directory is created before the client opens it. */
  file?: string
  url: string
}

async function openWasmClient(url: string): Promise<{ client: Client, backingFile: string | undefined }> {
  const { createWasmSqliteClient, localSqliteFilePath } = await import("@vite-hub/internal/runtime/sqlite-wasm")
  // SAFETY: The SQLite WASM client implements the libSQL Client methods that the journal store calls.
  const client = createWasmSqliteClient({ url }) as unknown as Client
  return { client, backingFile: localSqliteFilePath(url) }
}

/** Opens the libSQL client and the store of the default journal. */
export async function openDefaultLibsqlJournal(location: DefaultAgentInvocationsLibsqlLocation, retention: AgentRetentionPolicy | undefined): Promise<{ client: Client, store: Required<AgentInvocationStore> }> {
  const { file, ...config } = location
  if (file) (await import("./default-file.ts")).createJournalDirectory(file)
  const wasm = file && isWebContainer() ? await openWasmClient(config.url) : undefined
  const client = wasm?.client ?? await createOwnedLibsqlClientAsync(config)
  try {
    const options: LibsqlAgentInvocationStoreOptions & { client: Client } = {
      client,
      maxAge: retention?.maxAge === undefined ? false : retention.maxAge,
      maxRecords: retention?.maxRecords === undefined ? false : retention.maxRecords,
      maxSize: retention?.maxSize === undefined ? false : retention.maxSize,
    }
    return {
      client,
      store: wasm?.backingFile ? createFileBackedWasmJournalStore(options, wasm.backingFile) : createLibsqlAgentInvocationStore(options),
    }
  }
  catch (error) {
    client.close()
    throw error
  }
}
