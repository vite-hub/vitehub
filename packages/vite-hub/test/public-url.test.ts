import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mergeConfig, type Plugin } from "vite"
import { describe, expect, it } from "vitest"
import { vitehub, type ViteHubOptions } from "../src/index.ts"

function publicUrlPlugin(publicUrl: ViteHubOptions["publicUrl"], consoleOptions?: ViteHubOptions["console"]): Plugin {
  const plugin = vitehub({ console: consoleOptions, host: "node", publicUrl })
    .find((candidate): candidate is Plugin => !!candidate && typeof candidate === "object" && "name" in candidate && candidate.name === "vite-hub/public-url")
  if (!plugin) throw new Error("Missing public URL plugin.")
  return plugin
}

function define(plugin: Plugin, root: string, command: "build" | "serve") {
  // SAFETY: The plugin reads only the config root and command, which this fixture supplies.
  const hook = plugin.config as (config: { root: string }, env: { command: string }) => { define?: Record<string, string> } | undefined
  return hook({ root }, { command })?.define
}

describe("vitehub({ publicUrl })", () => {
  it("defines the configured origin for signed Console requests in development", () => {
    expect(define(publicUrlPlugin("http://localhost:3000", {}), process.cwd(), "serve")).toEqual({
      __VITEHUB_PUBLIC_URL__: JSON.stringify({ url: "http://localhost:3000" }),
    })
    expect(define(publicUrlPlugin("https://production.example.com", { auth: false }), process.cwd(), "serve")).toEqual({ __VITEHUB_PUBLIC_URL__: "{}" })
  })

  it("leaves a build without publicUrl to VITEHUB_PUBLIC_URL, and keeps a development server on the request origin", () => {
    expect(define(publicUrlPlugin(undefined), process.cwd(), "build")).toBeUndefined()
    expect(define(publicUrlPlugin(undefined), process.cwd(), "serve")).toEqual({ __VITEHUB_PUBLIC_URL__: "{}" })
    expect(define(publicUrlPlugin(undefined, {}), process.cwd(), "serve")).toEqual({ __VITEHUB_PUBLIC_URL__: "{}" })
  })

  it("defines one origin, or one origin per discovered Agent, for builds only", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-public-url-"))
    try {
      for (const name of ["bot", "bot-dev"]) {
        await mkdir(join(root, "server/agents", name), { recursive: true })
        await writeFile(join(root, "server/agents", name, "agent.ts"), "export default {}\n")
      }
      expect(define(publicUrlPlugin("https://agents.example.com/"), root, "build")).toEqual({
        __VITEHUB_PUBLIC_URL__: JSON.stringify({ url: "https://agents.example.com" }),
      })
      const byAgent = publicUrlPlugin(agent => agent === "bot" ? "https://agent.example.com" : "https://agent-dev.example.com")
      expect(define(byAgent, root, "build")).toEqual({
        __VITEHUB_PUBLIC_URL__: JSON.stringify({ agents: { bot: "https://agent.example.com", "bot-dev": "https://agent-dev.example.com" } }),
      })
      expect(define(byAgent, root, "serve")).toEqual({ __VITEHUB_PUBLIC_URL__: "{}" })
      expect(() => define(publicUrlPlugin("https://agents.example.com/app"), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
      expect(() => define(publicUrlPlugin("https://agents.example.com/?"), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
      expect(() => define(publicUrlPlugin(""), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
      expect(() => define(publicUrlPlugin("https://user:secret@agents.example.com"), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
      expect(() => define(publicUrlPlugin("https://@agents.example.com"), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
      expect(() => define(publicUrlPlugin("https://:@agents.example.com"), root, "build")).toThrow(expect.objectContaining({ code: "VITE_HUB_PUBLIC_URL_INVALID" }))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("gives the CLI one public origin as the default --url of deployed-app commands", async () => {
    const cli = (plugin: Plugin) => (plugin as Plugin & { vitehub?: { cli?: () => { publicUrl?: string } } }).vitehub?.cli?.()
    expect(cli(publicUrlPlugin("https://agents.example.com/"))).toEqual({ namespaces: [], publicUrl: "https://agents.example.com" })
    expect(cli(publicUrlPlugin(() => "https://agents.example.com"))).toBeUndefined()
    expect(cli(publicUrlPlugin(undefined))).toBeUndefined()
  })

  it("keeps an existing noExternal: true for server environments", () => {
    // SAFETY: The hook reads only the environment consumer, resolve options, and command, which this fixture supplies.
    const configEnvironment = publicUrlPlugin(undefined).configEnvironment as (name: string, config: { consumer: string, resolve?: { noExternal?: true | string[] } }, env: { command: string }) => { resolve: { noExternal: unknown } } | undefined
    const hook = (name: string, config: { consumer: string, resolve?: { noExternal?: true | string[] } }) => configEnvironment(name, config, { command: "build" })
    expect(hook("nitro", { consumer: "server", resolve: { noExternal: true } })).toBeUndefined()
    expect(hook("nitro", { consumer: "server", resolve: { noExternal: ["vite-hub"] } })?.resolve.noExternal).toEqual(["@vite-hub/runtime"])
    const existing = { consumer: "server", resolve: { noExternal: ["vite-hub", "@vite-hub/runtime"] } }
    expect(hook("nitro", existing)).toBeUndefined()
    const config = { consumer: "server", resolve: { noExternal: ["vite-hub"] } }
    expect(mergeConfig(config, hook("nitro", config) ?? {}).resolve.noExternal).toEqual(["vite-hub", "@vite-hub/runtime"])
    expect(hook("client", { consumer: "client" })).toBeUndefined()
  })

  it("lets Node load the runtime package in the Nitro environment of vite dev", () => {
    // SAFETY: The hook reads only the environment consumer, resolve options, and command, which this fixture supplies.
    const configEnvironment = publicUrlPlugin(undefined).configEnvironment as (name: string, config: { consumer: string }, env: { command: string }) => unknown
    expect(configEnvironment("nitro", { consumer: "server" }, { command: "serve" })).toBeUndefined()
    expect(configEnvironment("ssr", { consumer: "server" }, { command: "serve" })).toEqual({ resolve: { noExternal: ["@vite-hub/runtime"] } })
  })
})
