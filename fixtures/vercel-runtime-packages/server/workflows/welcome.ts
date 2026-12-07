import { defineWorkflow } from "vite-hub/workflow"

export default defineWorkflow<{ email: string }>({
  async run(event, step) {
    return await step.do("send", () => ({ sent: event.payload.email }))
  },
})
