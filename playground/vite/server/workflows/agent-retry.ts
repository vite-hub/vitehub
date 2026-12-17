import { defineAgent, runAgent } from "@vite-hub/agent"
import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow<{ marker: string }>({
  async run(event, step) {
    const marker = await step.do("agent", async () => {
      const agent = defineAgent({ runtime: false, driver: { run: ({ input }) => String(input.prompt) } })
      const [error, result] = await runAgent(agent, { prompt: event.payload.marker })
      if (error) throw error
      return result.text
    })
    return await step.do("publish", { retries: { limit: 1, delay: "1s" } }, ({ attempt }) => {
      if (attempt === 1) throw new Error("Simulated interruption after Agent completion.")
      return { attempt, marker }
    })
  },
})
