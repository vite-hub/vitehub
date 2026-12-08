import { useWorkspace, type WorkspaceName } from "@vite-hub/workspace"
import { isWorkspaceName } from "@vite-hub/workspace"

declare global {
  interface ViteHubWorkspaceNameMap {
    docs: true
  }
  interface ViteHubWorkspaceAssetMap {
    docs: "guide.md"
  }
}

declare const project: string
declare const titles: Record<WorkspaceName, string>
// @ts-expect-error An unchecked name is not a generated or validated name.
useWorkspace(project)
if (isWorkspaceName(project)) {
  useWorkspace(project).fs.readFile("runtime.txt")
  useWorkspace(project, { mode: "write" })
  // @ts-expect-error Runtime validation does not prove membership in the generated catalog.
  titles[project]
}
useWorkspace("docs").fs.readFile("guide.md")
// @ts-expect-error Literal Workspace names still infer generated asset paths.
useWorkspace("docs").fs.readFile("runtime.txt")
