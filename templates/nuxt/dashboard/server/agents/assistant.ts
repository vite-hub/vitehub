import { defineAgent } from "vite-hub/agent"
import { mcp } from "vite-hub/agent/capabilities"
import { appMcp } from "vite-hub/mcp/agent"

export default defineAgent({
  description: "Answers questions about the feedback inbox.",
  instructions: "You help a product team triage customer feedback. Read the inbox with the app tools before you answer. Answer in two or three short sentences, and name the numbers.",
  driver: { model: "openai/gpt-5.1-mini" },
  capabilities: [mcp({ servers: { app: appMcp() } })],
})
