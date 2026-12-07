import type { RenameRow } from "./types.ts"

export const workspaceRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "workspace", name: "source", fix: "Import the Source helpers by name from `vite-hub/workspace`: `file`, `glob`, `github`, `markdown`, `mcpResources`, `url`, `custom`. `source.github(options)` is `github(options)`." },
]
