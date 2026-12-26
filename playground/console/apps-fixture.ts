import type { ConsoleRpcResult } from "../../packages/vite-hub/src/console/runtime/rpc.ts"
import { buildConsoleApps } from "../../packages/vite-hub/src/console/local-apps.ts"

export const consoleApps = () => buildConsoleApps(import.meta.dirname, [])

const orders = [
  { id: "1042", customer: "Ada", total: "€42.00" },
  { id: "1041", customer: "Grace", total: "€18.50" },
]

export async function appsFixture(operation: string, input: Record<string, unknown>): Promise<ConsoleRpcResult | undefined> {
  if (operation === "shop.orders") return { ok: true, value: orders }
  if (operation !== "sections.viewer") return undefined
  const viewer = (await consoleApps()).viewers.find(item => item.section === input.section && item.entry === input.entry)
  return viewer && { ok: true, value: viewer }
}
