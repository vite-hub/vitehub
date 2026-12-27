import type { ConsoleRpcResult } from "../../packages/vite-hub/src/console/runtime/rpc.ts"
import { buildConsoleApps } from "../../packages/vite-hub/src/console/local-apps.ts"

const enabled = process.env.VITEHUB_PLAYGROUND_APPS === "on"

export async function consoleApps() {
  return enabled ? buildConsoleApps(import.meta.dirname, []) : { sections: [], viewers: [] }
}

const orders = [
  { id: "1042", customer: "Ada", total: "€42.00" },
  { id: "1041", customer: "Grace", total: "€18.50" },
]

export async function appsFixture(operation: string, input: Record<string, unknown>): Promise<ConsoleRpcResult | undefined> {
  if (!enabled) return undefined
  if (operation === "shop.orders") return { ok: true, value: orders }
  if (operation !== "sections.viewer") return undefined
  const viewer = (await consoleApps()).viewers.find(item => item.section === input.section && item.entry === input.entry)
  return viewer && { ok: true, value: viewer }
}
