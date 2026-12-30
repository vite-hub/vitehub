import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { WorkspaceCapabilities, WorkspaceStore } from "./types.ts"

export const localStoreCapabilities = defineDriverCapabilities("local", {
  persistent: true,
  retainedHistory: false,
  conditionalWrites: true,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: false,
  partitions: false,
}, {
  retainedHistory: "The local Store keeps the files on disk and no earlier revisions. Use the Blob + Database Store or the GitHub Store for history.",
  deleteRef: "The local Store keeps no refs.",
  revisionStats: "The local Store keeps no revisions to count.",
  gitAuthor: "The local Store makes no Git commits.",
  partitions: "The local Store keeps one folder per Workspace. Use the Blob + Database Store for partitions.",
})

export const memoryStoreCapabilities = defineDriverCapabilities("memory", {
  persistent: false,
  retainedHistory: false,
  conditionalWrites: true,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: false,
  partitions: false,
}, {
  persistent: "The memory Store ends with the process.",
  retainedHistory: "The memory Store keeps the files and no earlier revisions. Use the Blob + Database Store or the GitHub Store for history.",
  deleteRef: "The memory Store keeps no refs.",
  revisionStats: "The memory Store keeps no revisions to count.",
  gitAuthor: "The memory Store makes no Git commits.",
  partitions: "The memory Store keeps one set of files per Workspace. Use the Blob + Database Store for partitions.",
})

export const githubStoreCapabilities = defineDriverCapabilities("github", {
  persistent: true,
  retainedHistory: true,
  conditionalWrites: true,
  deleteRef: true,
  revisionStats: true,
  gitAuthor: true,
  partitions: false,
}, {
  partitions: "The GitHub Store keeps one branch per Workspace. Use the Blob + Database Store for partitions.",
})

export const cloudflareStoreCapabilities = defineDriverCapabilities("cloudflare", {
  persistent: true,
  retainedHistory: false,
  conditionalWrites: true,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: true,
  partitions: false,
}, {
  retainedHistory: "The Artifacts Store keeps the working tree and does not expose earlier revisions yet. Use the Blob + Database Store or the GitHub Store for history.",
  deleteRef: "The Artifacts Store keeps no refs that a Workspace can delete.",
  revisionStats: "The Artifacts Store reports no revision statistics.",
  partitions: "The Artifacts Store keeps one repository per Workspace. Use the Blob + Database Store for partitions.",
})

export const vercelStoreCapabilities = defineDriverCapabilities("vercel", {
  persistent: true,
  retainedHistory: false,
  conditionalWrites: false,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: false,
  partitions: false,
}, {
  retainedHistory: "The Vercel Blob Store keeps the files and no earlier revisions. Use the Blob + Database Store or the GitHub Store for history.",
  conditionalWrites: "Vercel Blob has no write that checks the digest of the file it replaces.",
  deleteRef: "The Vercel Blob Store keeps no refs.",
  revisionStats: "The Vercel Blob Store keeps no revisions to count.",
  gitAuthor: "The Vercel Blob Store makes no Git commits.",
  partitions: "The Vercel Blob Store keeps one set of files per Workspace. Use the Blob + Database Store for partitions.",
})

export const blobDatabaseStoreCapabilities = defineDriverCapabilities("blob-database", {
  persistent: true,
  retainedHistory: true,
  conditionalWrites: true,
  deleteRef: true,
  revisionStats: true,
  gitAuthor: false,
  partitions: true,
}, {
  gitAuthor: "The Blob + Database Store saves the author as revision metadata and makes no Git commits.",
})

const customStoreReasons = {
  persistent: "The custom Store does not declare that it keeps files after the process ends.",
  retainedHistory: "The custom Store has no `history`. Use the Blob + Database Store or the GitHub Store for history.",
  conditionalWrites: "The custom Store has no `writeFileConditional`.",
  deleteRef: "The custom Store has no `history.deleteRef`.",
  revisionStats: "The custom Store has no `history`, so it counts no revisions.",
  gitAuthor: "The custom Store does not declare that it gives an author to Git commits.",
  partitions: "The custom Store has no `partitions`.",
} as const

export function workspaceStoreCapabilities(store: WorkspaceStore): WorkspaceCapabilities {
  if (store.capabilities) return store.capabilities
  const retainedHistory = Boolean(store.history)
  return defineDriverCapabilities("custom", {
    persistent: false,
    retainedHistory,
    conditionalWrites: typeof store.writeFileConditional === "function",
    deleteRef: typeof store.history?.deleteRef === "function",
    revisionStats: retainedHistory,
    gitAuthor: false,
    partitions: Boolean(store.partitions),
  }, customStoreReasons)
}

const unknownStoreCapabilities = defineDriverCapabilities("store", {
  persistent: false,
  retainedHistory: false,
  conditionalWrites: false,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: false,
  partitions: false,
}, {
  persistent: "The Workspace Store does not declare that it keeps files after the process ends.",
  retainedHistory: "The Workspace Store keeps no retained history. Use the Blob + Database Store or the GitHub Store for history.",
  conditionalWrites: "The Workspace Store has no conditional writes.",
  deleteRef: "The Workspace Store keeps no refs to delete.",
  revisionStats: "The Workspace Store keeps no revisions to count.",
  gitAuthor: "The Workspace Store does not declare that it gives an author to Git commits.",
  partitions: "The Workspace Store has no partitions.",
})

const pendingReason = "ViteHub cannot read this Workspace Store before the Workspace loads. Call `loadCapabilities()` to load the Workspace and read the flags of its Store."

export const pendingStoreCapabilities = defineDriverCapabilities("store", {
  persistent: false,
  retainedHistory: false,
  conditionalWrites: false,
  deleteRef: false,
  revisionStats: false,
  gitAuthor: false,
  partitions: false,
}, {
  persistent: pendingReason,
  retainedHistory: pendingReason,
  conditionalWrites: pendingReason,
  deleteRef: pendingReason,
  revisionStats: pendingReason,
  gitAuthor: pendingReason,
  partitions: pendingReason,
})

export function workspaceOperationUnsupported(capabilities: WorkspaceCapabilities | undefined, operation: keyof WorkspaceCapabilities, reason?: string) {
  return unsupportedOperation("WORKSPACE", capabilities ?? unknownStoreCapabilities, operation, reason)
}
