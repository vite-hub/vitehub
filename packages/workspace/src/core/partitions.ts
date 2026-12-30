/**
 * Workspace partitions. A partition opens a Workspace with its own files, history, and metadata on a Store that has
 * `partitions`. The partition is part of the Store identity, so this module checks it and never rewrites it.
 */
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

import type { WorkspaceStore, WorkspaceStorePartitions } from "./types.ts"

const partitionPattern = /^[\w.-]+(?:\/[\w.-]+)*$/

export function assertWorkspacePartition(partition: string): string {
  if (partition.length > 128 || !partitionPattern.test(partition) || partition.split("/").some(part => part === "." || part === "..")) {
    throw workspaceErrorDiagnostics.WORKSPACE_PARTITION_INVALID({ partition: JSON.stringify(partition.slice(0, 200)) })
  }
  return partition
}

export function workspaceStorePartitions(store: WorkspaceStore, workspace: string): WorkspaceStorePartitions {
  if (!store.partitions) throw workspaceErrorDiagnostics.WORKSPACE_PARTITION_UNSUPPORTED({ workspace })
  return store.partitions
}
