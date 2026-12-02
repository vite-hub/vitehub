import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { createTestHarness } from "wrangler"

import type { Unstable_RawConfig } from "wrangler"

const serverRoot = new URL("../../.output/server/", import.meta.url)
const config: Unstable_RawConfig = JSON.parse(readFileSync(new URL("wrangler.json", serverRoot), "utf8"))
const server = createTestHarness({
  root: fileURLToPath(serverRoot),
  workers: [{ config: { ...config, no_bundle: false, rules: [] } }],
})

const { url } = await server.listen()
process.env.MCP_URL = new URL("/mcp", url).href
try {
  await import("./run.ts")
}
finally {
  await server.close()
}
