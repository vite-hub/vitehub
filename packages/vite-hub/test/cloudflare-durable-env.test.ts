import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { Miniflare } from "miniflare"
import { createBuilder } from "vite"
import { afterEach, describe, expect, it } from "vitest"

import { vitehub } from "vite-hub"

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true })
})

const lookupModule = resolve(import.meta.dirname, "../../internal/src/runtime/cloudflare-env-lookup.ts")

const files = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "server/utils/probe.ts": `import { getActiveCloudflareEnv } from ${JSON.stringify(lookupModule)}
    export const durable: { closed?: string, state?: { storage: { setAlarm(time: number): Promise<void> }, getWebSockets(): Array<{ send(message: string): void }> } } = {}
    export function probe(): string {
      return String(getActiveCloudflareEnv()?.GREETING ?? "missing")
    }
  `,
  "server/plugins/durable.ts": `import { durable, probe } from "../utils/probe"
    export default (nitroApp) => {
      nitroApp.hooks.hook("cloudflare:durable:init", (_object, { state }) => {
        durable.state = state
      })
      nitroApp.hooks.hook("cloudflare:durable:alarm", async () => {
        const result = probe()
        for (const socket of durable.state.getWebSockets()) socket.send("alarm " + result)
      })
    }
  `,
  "server/routes/_ws.ts": `import { defineWebSocketHandler } from "nitro/h3"
    import { durable, probe } from "../utils/probe"
    export default defineWebSocketHandler({
      async open(peer) {
        peer.send("open " + probe())
      },
      async message(peer, message) {
        if (message.text() === "alarm") return void await durable.state.storage.setAlarm(Date.now())
        peer.send("message " + probe())
      },
      close() {
        durable.closed = probe()
      },
    })
  `,
  "server/routes/closed.ts": `import { durable } from "../utils/probe"
    export default () => ({ close: durable.closed ?? null })
  `,
}

async function build(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-cloudflare-durable-env-"))
  roots.push(root)
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({
    logLevel: "silent",
    nitro: { features: { websocket: true } },
    plugins: [vitehub({ host: "cloudflare" }), nitro() as never],
    root,
  } as never)
  await builder.buildApp()
  return join(root, ".output/server")
}

describe("Durable Object callbacks on Cloudflare", () => {
  it("find the bindings in socket and alarm callbacks when the Worker served no request", { timeout: 300_000 }, async () => {
    const server = await build()
    const wrangler = JSON.parse(await readFile(join(server, "wrangler.json"), "utf8")) as { compatibility_flags?: string[] }
    const modules = (await readdir(server, { recursive: true })).filter(file => file.endsWith(".mjs"))
    for (const flag of [undefined, "no_global_navigator", "disallow_importable_env"]) {
      expect(await run(server, modules, [...wrangler.compatibility_flags ?? [], ...flag ? [flag] : []]), flag).toEqual({ close: "hello", replies: ["open hello", "message hello", "alarm hello"] })
    }
  })
})

async function run(server: string, modules: string[], flags: string[]): Promise<{ close: unknown, replies: string[] }> {
  const runtime = new Miniflare({
    workers: [
      {
        name: "caller",
        compatibilityDate: "2026-04-20",
        durableObjects: { ROOMS: { className: "$DurableObject", scriptName: "app", useSQLite: true } },
        modules: true,
        script: `export default { fetch: (request, env) => env.ROOMS.get(env.ROOMS.idFromName("server")).fetch(request) }`,
      },
      {
        name: "app",
        compatibilityDate: "2026-04-20",
        compatibilityFlags: [...new Set([...flags, "nodejs_compat"])],
        durableObjects: { $DurableObject: { className: "$DurableObject", useSQLite: true } },
        bindings: { GREETING: "hello" },
        modules: ["index.mjs", ...modules.filter(file => file !== "index.mjs")].map(file => ({ path: join(server, file), type: "ESModule" as const })),
        modulesRoot: server,
      },
    ],
  })
  try {
    const socket = (await runtime.dispatchFetch("https://example.com/_ws", { headers: { upgrade: "websocket" } })).webSocket!
    const received: string[] = []
    const waiters: Array<() => void> = []
    socket.addEventListener("message", (event) => {
      received.push(String(event.data))
      waiters.shift()?.()
    })
    const next = () => new Promise<void>(done => waiters.push(done))
    let reply = next()
    socket.accept()
    await reply
    reply = next()
    socket.send("hello")
    await reply
    reply = next()
    socket.send("alarm")
    await reply
    socket.close()

    let closed: { close: unknown } = { close: null }
    for (let attempt = 0; attempt < 50 && closed.close === null; attempt++) {
      await new Promise(done => setTimeout(done, 20))
      closed = await (await runtime.dispatchFetch("https://example.com/closed")).json() as { close: unknown }
    }
    return { close: closed.close, replies: received }
  }
  finally {
    await runtime.dispose()
  }
}
