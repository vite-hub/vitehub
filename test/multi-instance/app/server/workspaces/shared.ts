import { defineWorkspace } from "vite-hub/workspace"
import { createBlobDatabaseWorkspaceStore } from "vite-hub/workspace/blob-database"

export default defineWorkspace({
  store: createBlobDatabaseWorkspaceStore({ blob: "default", database: "default", workspace: "multi-instance" }),
})
