import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { aiGatewayEnv } from "@vite-hub/gateways"
import { forgeEnv } from "@vite-hub/internal/forge"
import { builtInChannelEnv } from "../src/channel-env.ts"
import { discoverAgentChannelEnv, discoverAgentGatewayEnv } from "../src/channel-env-discovery.ts"

const tables = { channel: builtInChannelEnv, forge: forgeEnv, gateway: aiGatewayEnv }

function fields(table: Readonly<Record<string, Readonly<Record<string, { description?: string }>>>>) {
  return Object.entries(table).flatMap(([group, entries]) => Object.entries(entries).map(([field, { description }]) => [`${group}.${field}`, description] as const))
}

// One plain sentence: Setup pages and the Console show it next to the variable names.
function isOneSentence(description: string | undefined) {
  return typeof description === "string" && /^[A-Z].*\.$/.test(description) && !/\.\s/.test(description) && !description.includes("—") && description.length <= 100
}

describe("Server Env that ViteHub declares for Channels, Forges and gateways", () => {
  it.each(Object.entries(tables))("describes each %s field in one sentence", (_kind, table) => {
    const undescribed = fields(table).filter(([, description]) => !isOneSentence(description))
    expect(undescribed).toEqual([])
  })

  it("passes each description to the declarations that discovery adds", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-package-env-descriptions-"))
    try {
      const channels = Object.keys(builtInChannelEnv)
      const gateways = Object.keys(aiGatewayEnv)
      await mkdir(join(root, "server", "agents"), { recursive: true })
      await writeFile(join(root, "server", "agents", "every.ts"), [
        `import { defineAgent } from "vite-hub/agent"`,
        `import { forge } from "vite-hub/agent/capabilities"`,
        `import { ${channels.join(", ")} } from "vite-hub/channels/adapters"`,
        `import { ${gateways.join(", ")} } from "vite-hub/gateways"`,
        `export const gateways = [${gateways.map(name => `${name}()`).join(", ")}]`,
        `export default defineAgent({ capabilities: [forge()], channels: { ${channels.map(name => `${name}: ${name}()`).join(", ")} } })`,
      ].join("\n"))
      const declared = { ...discoverAgentGatewayEnv({ rootDir: root }), ...discoverAgentChannelEnv({ rootDir: root }) }
      expect(Object.keys(declared).sort()).toEqual([...new Set([...channels, ...gateways])].sort())
      const missing = Object.entries(declared).flatMap(([group, entries]) =>
        Object.entries(entries).filter(([, entry]) => !isOneSentence(entry.description)).map(([field]) => `${group}.${field}`))
      expect(missing).toEqual([])
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
