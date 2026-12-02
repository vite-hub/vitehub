import { withAgentProcessHost } from "@vite-hub/agent/process"

export function withHarnessHost(definition, record) {
  return withAgentProcessHost(definition, {
    async create({ agentName }) {
      let status = "starting"
      return {
        start() {
          status = "accepting"
          void record("host-start", agentName)
        },
        async close() {
          status = "drained"
          await record("host-close", agentName)
        },
        wake() {},
        status: () => status,
        health: async () => ({ status: "healthy" }),
      }
    },
  })
}
