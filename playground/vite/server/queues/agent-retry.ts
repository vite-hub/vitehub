import { defineAgent, runAgent } from "@vite-hub/agent"
import { kv } from "@vite-hub/kv"
import { defineQueue } from "@vite-hub/queue"

export default defineQueue<{ marker: string }>({
  retries: { limit: 2 },
  async run({ attempts, payload, id }) {
    const agent = defineAgent({ runtime: false, driver: { run: ({ input }) => String(input.prompt) } })
    const [error, result] = await runAgent(agent, { prompt: payload.marker })
    if (error) throw error
    const [writeError] = await kv.set(`agent-retry:${payload.marker}:${attempts}`, { id, marker: result.text }, { ttl: "15m" })
    if (writeError) throw writeError
    if (attempts === 1) throw new Error("Simulated interruption before queue acknowledgement.")
  },
})
