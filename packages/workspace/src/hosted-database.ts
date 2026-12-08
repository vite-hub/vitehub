import { resolve } from "node:path"

import { setWorkspaceRuntimeConfig } from "./runtime/config.ts"
import { getWorkspaceHostedStoreLoader, setWorkspaceHostedStoreLoader } from "./runtime/hosted-store-loader.ts"
import { createBlobDatabaseWorkspaceStore } from "./storage/blob-database.ts"
import { resolveDatabaseWorkspaceStore } from "./storage/provider.ts"

import type { DatabaseWorkspaceStoreOptions, ResolvedWorkspaceModuleOptions } from "./core/types.ts"

export interface HostedDatabaseWorkspaceRuntimeOptions {
  assets?: boolean | string[]
  root?: string
  store?: Partial<DatabaseWorkspaceStoreOptions> & { driver: "database" }
}

export function installHostedDatabaseWorkspaceStore(): void {
  const existingWorkspaceHostedStoreLoader = getWorkspaceHostedStoreLoader()
  setWorkspaceHostedStoreLoader((storeOptions, workspaceName) => {
    if (storeOptions.driver !== "database") return existingWorkspaceHostedStoreLoader?.(storeOptions, workspaceName)
    const { blob = "default", database = "default", prefix } = storeOptions
    return createBlobDatabaseWorkspaceStore({ blob, database, workspace: workspaceName, ...(prefix === undefined ? {} : { prefix }) })
  })
}

export function configureHostedDatabaseWorkspaceRuntime(options: HostedDatabaseWorkspaceRuntimeOptions = {}): ResolvedWorkspaceModuleOptions {
  const config: ResolvedWorkspaceModuleOptions = {
    assets: options.assets,
    root: resolve(process.cwd(), options.root || ".vitehub/workspaces"),
    store: resolveDatabaseWorkspaceStore(options.store),
  }
  installHostedDatabaseWorkspaceStore()
  setWorkspaceRuntimeConfig(config)
  return config
}

export type { DatabaseWorkspaceStoreOptions }
