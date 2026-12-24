import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { vi } from "vitest"
import { z } from "zod"

import { agentPlugins, getPluginReports } from "../../src/capabilities.ts"
import { capabilityFinishDeliveryReminderSymbol } from "../../src/capability-runtime.ts"
import { defineAgent, defineCapability } from "../../src/index.ts"
import { finalChannelOutputContextKey } from "../../src/internal/final-channel-output.ts"

import type { AgentRunInput, AgentToolDefinition } from "../../src/types.ts"
import type { PluginHookEvent } from "@vite-hub/internal/agent-plugins"

const temporaryRoot = join(import.meta.dirname, "../../../../.vitest-tmp")
const schema = (kind: string) => `https://agent-plugins.org/schemas/1.1.0/${kind}.schema.json`

export type HookBodies = Partial<Record<PluginHookEvent, string>>

export interface HookedPlugin {
  inputs: (event: PluginHookEvent) => Promise<Record<string, unknown>[]>
  root: string
  close: () => Promise<void>
}

export const fail = "process.exit(1)"

export async function hookedPlugin(bodies: HookBodies): Promise<HookedPlugin> {
  await mkdir(temporaryRoot, { recursive: true })
  const base = await realpath(await mkdtemp(join(temporaryRoot, "plugin-hooks-driver-")))
  vi.stubEnv("PATH", `${dirname(process.execPath)}:/usr/bin:/bin`)
  vi.stubEnv("LANG", "C.UTF-8")
  vi.stubEnv("TMPDIR", base)
  const root = join(base, "plugin")
  const log = join(base, "log")
  await mkdir(join(root, "hooks"), { recursive: true })
  await mkdir(log)
  await writeFile(join(root, "plugin.json"), JSON.stringify({ $schema: schema("plugin"), name: "hooked", version: "1.0.0" }))
  const events = Object.keys(bodies) as PluginHookEvent[]
  await writeFile(join(root, "hooks.json"), JSON.stringify({ $schema: schema("hooks"), hooks: Object.fromEntries(events.map(event => [event, [{ command: `./hooks/${event}.cjs` }]])) }))
  for (const event of events) {
    const script = join(root, "hooks", `${event}.cjs`)
    await writeFile(script, [
      `#!${process.execPath}`,
      `const fs = require("node:fs")`,
      `const input = JSON.parse(fs.readFileSync(0, "utf8"))`,
      `fs.appendFileSync(${JSON.stringify(join(log, `${event}.jsonl`))}, JSON.stringify(input) + "\\n")`,
      `const print = value => process.stdout.write(JSON.stringify(value))`,
      bodies[event],
    ].join("\n"))
    await chmod(script, 0o755)
  }
  return {
    async inputs(event) {
      const text = await readFile(join(log, `${event}.jsonl`), "utf8").catch(() => "")
      return text.split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
    },
    root,
    close: () => rm(base, { force: true, recursive: true }),
  }
}

export function hookedAgent(root: string, tool: Pick<AgentToolDefinition, "execute" | "pluginProfile"> = {}, stepLimit?: number, finalChannel = false, reminder = false, maxToolResults = 8) {
  const lookup = vi.fn(tool.execute ?? (async ({ city }: { city: string }) => ({ celsius: 20, city })))
  let input: AgentRunInput = {}
  const finished = vi.fn()
  const agent = defineAgent({
    name: "hooked",
    capabilities: [
      agentPlugins({ dataDir: join(root, "../data"), plugins: { guard: root } }),
      Object.assign(defineCapability({
        id: "lookup",
        resolve(context) {
          input = context.input.get()
          if (finalChannel) context.context.set(finalChannelOutputContextKey, true)
        },
        tools: () => ({ lookup: { description: "Look up the weather of a city.", execute: lookup, inputSchema: z.object({ city: z.string() }), pluginProfile: tool.pluginProfile } }),
      }), reminder ? {
        [capabilityFinishDeliveryReminderSymbol]: {
          capabilityId: "lookup",
          tool: "lookup",
          next() {
            if (!reminder) return
            reminder = false
            return { instruction: "Deliver the answer.", turn: 1, turns: 1 }
          },
        },
      } : {}),
    ],
    driver: { execution: { stepLimit, workspaceFallback: { maxToolResults } }, instructions: "Answer briefly.", model: "openai/gpt-5.1" },
    hooks: { "agent:finish": (event) => { finished(event.invocation.usage) } },
    runtime: false,
  })
  return { agent, finished, lookup, reports: () => getPluginReports(input) }
}
