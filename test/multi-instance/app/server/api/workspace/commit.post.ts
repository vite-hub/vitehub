import { defineHandler, readBody } from "h3"
import { useWorkspace } from "vite-hub/workspace"

export default defineHandler(async (event) => {
  const { ifHead, path, value } = await readBody<{ ifHead: string | null, path: string, value: string }>(event) ?? { ifHead: null, path: "", value: "" }
  const [error, revision] = await useWorkspace("shared", { mode: "write" }).history.commit({ changes: { put: { [path]: value } }, ifHead })
  if (error?.code === "WORKSPACE_CONFLICT") return { conflict: true }
  if (error) throw error
  return { id: revision.id }
})
