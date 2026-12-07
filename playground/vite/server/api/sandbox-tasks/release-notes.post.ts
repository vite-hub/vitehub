import { defineEventHandler, readBody } from "h3"

import { useSandboxTask } from "@vite-hub/sandbox/task"

export default defineEventHandler(async (event) => {
  const [error, result] = await useSandboxTask("release-notes").run(await readBody(event))
  if (error)
    throw error

  return { result }
})
