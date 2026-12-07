import { defineWorkflow } from "vite-hub/workflow"

export default defineWorkflow<{ userId: number }>({
  async run(event, step) {
    await step.do("start", () => {
      console.info(`Start the onboarding of user ${event.payload.userId}.`)
    })
  },
})
