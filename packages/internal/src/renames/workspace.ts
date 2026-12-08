import type { RenameRow } from "./types.ts"

export const workspaceRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "workspace", name: "source", fix: "Import the Source helpers by name from `vite-hub/workspace`: `file`, `glob`, `github`, `markdown`, `mcpResources`, `url`, `custom`. `source.github(options)` is `github(options)`." },
  { kind: "removed-export", module: "workspace", name: "useWorkspaceFiles", fix: "Use `useWorkspace(name, { mode })` from `vite-hub/workspace`. Each method returns `[error, data]`: `const [error, text] = await useWorkspace(name).fs.readFile(path)`." },
  { kind: "removed-export", module: "workspace/cloudflare", name: "configureCloudflareWorkspaceRuntime", fix: "Remove the call. The `vitehub()` Vite plugin installs the Cloudflare Workspace runtime from `workspace.store`." },
  { kind: "removed-export", module: "workspace/cloudflare", name: "createCloudflareArtifactsWorkspaceStore", fix: "Set `store: { driver: \"cloudflare\" }` on the Workspace Definition or in `workspace.store`." },
  { kind: "removed-export", module: "workspace/files", name: "useWorkspaceFiles", fix: "Use `useWorkspace(name, { mode })` from `vite-hub/workspace`. Each method returns `[error, data]`: `const [error, text] = await useWorkspace(name).fs.readFile(path)`." },
  { kind: "renamed-option", module: "workspace", call: "workspace.startSession", from: "abortSignal", to: "signal" },
  { kind: "renamed-option", module: "workspace", call: "workspace.materializeSources", from: "abortSignal", to: "signal" },
  { kind: "renamed-option", module: "workspace", call: "session.exec", argument: 2, from: "abortSignal", to: "signal" },
  { kind: "renamed-option", module: "workspace", call: "session.diff", from: "abortSignal", to: "signal" },
  { kind: "renamed-option", module: "workspace", call: "session.commit", from: "abortSignal", to: "signal" },
  { kind: "renamed-option", module: "workspace", call: "session.close", from: "abortSignal", to: "signal" },
  { kind: "renamed-method", module: "workspace", receiver: "fs", from: "movePath", to: "rename" },
  { kind: "renamed-method", module: "workspace", receiver: "fs", from: "copyPath", to: "copyFile" },
  { kind: "renamed-error-code", module: "workspace", from: "WORKSPACE_R0069", to: ["WORKSPACE_OPERATION_UNSUPPORTED"] },
  { kind: "renamed-option", module: "workspace", call: "workspace.tools.write", from: "movePath", to: "rename" },
  { kind: "renamed-option", module: "workspace", call: "workspace.tools.write", from: "copyPath", to: "copyFile" },
  { kind: "tuple-result", module: "workspace", use: "useWorkspace", receiver: "", methods: ["diff", "getMeta", "materializeSources", "setMeta", "snapshot", "startSession", "sync"] },
  { kind: "tuple-result", module: "workspace", use: "useWorkspace", receiver: "fs", methods: ["appendFile", "copyFile", "copyPath", "exists", "glob", "list", "materializeSources", "mkdir", "movePath", "readFile", "rename", "rm", "search", "stat", "writeFile"] },
  { kind: "tuple-result", module: "workspace", use: "useWorkspace", receiver: "history", methods: ["checkpoint", "commit", "deleteRef", "diff", "digest", "forksFrom", "head", "list", "merge", "open", "openPullRequest", "pullRequests", "rebase", "refs", "usage"] },
  { kind: "tuple-result", module: "workspace", use: "useWorkspace", receiver: "history.open()", methods: ["lastChanged", "list", "preload", "readFile", "stat"] },
]
