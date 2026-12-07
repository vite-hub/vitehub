import { defineWorkflow } from "vite-hub/workflow"

export default defineWorkflow<{ marker: string }>({
  async run(event, step) {
    return await step.do("roundtrip", () => ({ marker: event.payload.marker }))
  },
})
