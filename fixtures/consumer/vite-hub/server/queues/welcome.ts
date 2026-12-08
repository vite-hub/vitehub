import { defineQueue } from "vite-hub/queue"
import { useSandboxTask } from "vite-hub/sandbox/task"

export default defineQueue({
  run: async () => {
    const [error, result] = await useSandboxTask("image-optimizer").run({ queued: true })
    if (error?.message.includes('Unknown Sandbox Task "image-optimizer"'))
      throw error
    ;(globalThis as Record<string, unknown>).__vitehubQueueSandboxTaskResult = error
      ? { code: error.code, message: error.message }
      : result
    return result
  },
})
