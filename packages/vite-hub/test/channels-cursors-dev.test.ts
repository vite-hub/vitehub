import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { findViteHubNitroDevEnvironment } from "@vite-hub/internal/dev-endpoint"
import { signViteHubDevPeer, useViteHubDevPeerKey, viteHubDevPeerHeader } from "@vite-hub/internal/dev-peer"
import { callOperation } from "@vite-hub/internal/operations"
import { nitro } from "nitro/vite"
import { createServer } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "vite-hub"

it("marks cursors kept by Vite SSR as not visible to Nitro RPC without a cursor store", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(import.meta.dirname, ".channels-cursors-"))
  let server: Awaited<ReturnType<typeof createServer>> | undefined
  try {
    await mkdir(join(root, "server/channels"), { recursive: true })
    await mkdir(join(root, "app"))
    await writeFile(join(root, "package.json"), '{"type":"module"}\n')
    await writeFile(join(root, "server/channels/ticks.ts"), `
      import { defineChannel } from "vite-hub/channels"
      export default defineChannel({ adapter: {
        kind: "fixture",
        pull: ({ cursor }) => ({ events: [], cursor: String(Number(cursor ?? 0) + 1) }),
      } })
    `)
    await writeFile(join(root, "app/entry-server.ts"), `
      import { useChannel } from "vite-hub/channels/server"
      export default { fetch: async () => Response.json(await useChannel("ticks").pull()) }
    `)
    server = await createServer({
      appType: "custom", root, configFile: false,
      plugins: [vitehub({ agent: false, channels: true, database: false, env: false, host: "node" }), nitro({ devServer: { runner: "self" } })],
      server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    })
    const environment = findViteHubNitroDevEnvironment(server)
    if (!environment) throw new Error("Expected a Nitro dev environment.")
    const url = "http://localhost:5173"
    for (const cursor of ["1", "2"]) {
      const response = await environment.dispatchFetch(new Request(`${url}/ssr-pull`, { headers: { accept: "text/html" } }))
      expect(response.status, await response.clone().text()).toBe(200)
      expect(await response.json()).toMatchObject([null, { cursor }])
    }
    await expect(callOperation({
      url,
      env: {},
      roots: [root],
      async fetch(url, init) {
        const request = new Request(url, init)
        request.headers.set(viteHubDevPeerHeader, await signViteHubDevPeer(useViteHubDevPeerKey(), { method: request.method, path: new URL(request.url).pathname }))
        return environment.dispatchFetch(request)
      },
    }, "channels.cursors", { name: "ticks" })).resolves.toMatchObject({
      ok: true,
      output: { channels: [{ channel: "ticks", cursorScope: "runtime", cursors: {}, pull: true }] },
    })
  }
  finally {
    await server?.close()
    await rm(root, { force: true, recursive: true })
  }
})
