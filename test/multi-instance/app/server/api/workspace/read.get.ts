import { defineHandler, getQuery } from "h3"
import { useWorkspace } from "vite-hub/workspace"

export default defineHandler(async (event) => {
  const { path } = getQuery(event)
  const history = useWorkspace("shared").history
  const [headError, head] = await history.head()
  if (headError) throw headError
  if (!head) return { head: null, value: null }
  if (!path) return { head: head.id, value: null }
  const [openError, version] = await history.open(head.id)
  if (openError) throw openError
  const [readError, value] = await version.readFile(String(path))
  if (readError) throw readError
  return { head: head.id, value }
})
