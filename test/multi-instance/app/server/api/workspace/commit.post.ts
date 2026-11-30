import { defineHandler, readBody } from "h3"
import { isWorkspaceConflict, useWorkspace } from "vite-hub/workspace"

export default defineHandler(async (event) => {
  const { ifHead, path, value } = await readBody<{ ifHead: string | null, path: string, value: string }>(event) ?? { ifHead: null, path: "", value: "" }
  try {
    const revision = await useWorkspace("shared", { mode: "write" }).history.commit({ changes: { put: { [path]: value } }, ifHead })
    return { id: revision.id }
  }
  catch (error) {
    if (isWorkspaceConflict(error)) return { conflict: true }
    throw error
  }
})
