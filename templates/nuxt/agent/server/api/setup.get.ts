import { defineEventHandler } from "vite-hub/server"
import { useConnection } from "vite-hub/connections"
import { inspectServerEnv, useServerEnv } from "vite-hub/env"

import assistant from "../agents/assistant"
import labeller from "../agents/labeller"

export default defineEventHandler(async (event) => {
  const { entries } = await inspectServerEnv(event)
  const env = useServerEnv(event)
  const agents = { assistant, labeller }
  const [, google = "disconnected"] = await useConnection("google").status()

  return {
    model: env.ai.gatewayKey ? "gateway" : "emulator",
    keys: entries
      .filter(entry => entry.description)
      .map(entry => ({ name: entry.names?.at(-1) ?? entry.path ?? "", set: entry.status === "available" || entry.status === "defaulted", unlocks: entry.description! })),
    google,
    connectGoogle: env.google.clientId && env.google.clientSecret && env.connections.key ? "/_vitehub/connections/connect/google?return=/setup" : undefined,
    pageHosts: env.browser.hosts?.split(",").map(host => host.trim()).filter(Boolean) ?? [],
    channels: [
      { name: "inbox", path: "/_vitehub/channels/inbox" },
      ...Object.entries(agents).flatMap(([agent, definition]) => Object.keys(definition.channels ?? {}).map(channel => ({ name: `${agent} ${channel}`, path: `/_vitehub/agents/${agent}/webhooks/${channel}` }))),
    ],
  }
})
