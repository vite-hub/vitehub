import { defineHandler, getQuery } from "h3"
import { useWorkspace } from "vite-hub/workspace"

export default defineHandler(async (event) => {
  const { path } = getQuery(event)
  const history = useWorkspace("shared").history
  const head = await history.head()
  if (!head) return { head: null, value: null }
  return { head: head.id, value: path ? await (await history.open(head.id)).readFile(String(path)) : null }
})
