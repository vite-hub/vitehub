import { defineWorkflow } from "vite-hub/workflow"

import { instance, record } from "../oracle"

export default defineWorkflow<{ token: string }>({
  async run(event, step) {
    return await step.do("echo", async () => {
      await record("workflow", event.payload.token)
      return { instance, token: event.payload.token }
    })
  },
})
