import { justBashCapabilities } from "../../src/capabilities.ts"
import { createJustBashDriver } from "../../src/providers/just-bash.ts"
import { createWritableWorkspaceFs, workspaceMountPoint } from "../../src/workspace/index.ts"
import { MemoryWorkspace } from "../workspace-test-utils.ts"
import { defineShellConformance } from "./spec.ts"

let workspace: MemoryWorkspace | undefined

defineShellConformance({
  name: "just-bash",
  column: "`just-bash`",
  capabilities: justBashCapabilities(true),
  async setup(files) {
    workspace = new MemoryWorkspace(files)
  },
  driver() {
    if (!workspace) throw new Error("The Just Bash conformance Workspace is not set up.")
    return createJustBashDriver({ fs: createWritableWorkspaceFs(workspace) })
  },
  cwd: () => workspaceMountPoint,
  async teardown() {
    workspace = undefined
  },
})
