import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { viteHubDevPeerKeyEnv } from "@vite-hub/internal/dev-peer"
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import entry from "../src/console/runtime/server/entry.ts"
import site from "../src/console/runtime/server/entry-site-access.ts"
import { consoleEvent, routeRequest } from "./console-event.ts"

let root: string
const base = "/portal/_vitehub/console/"
const html = '<script type="module" src="/_vitehub/console/assets/main.js"></script>'

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-console-page-"))
  const client = join(root, "node_modules/vite-hub/dist/console-local")
  await mkdir(join(client, "assets/chunks"), { recursive: true })
  await writeFile(join(client, "index.html"), html)
  await writeFile(join(client, "assets/chunks/editor.js"), "export default 42")
  await writeFile(join(root, "node_modules/vite-hub/package.json"), '{"name":"vite-hub"}')
})

afterAll(() => rm(root, { force: true, recursive: true }))

beforeEach(() => {
  vi.stubEnv(viteHubDevPeerKeyEnv, undefined)
  installConsoleDevelopment(root, true)
  installConsoleAccess({ mode: "local" })
})

afterEach(() => {
  vi.unstubAllEnvs()
  installConsoleDevelopment(root, false)
  installConsoleAccess({ mode: "token" })
})

function request(url: string, method = "GET") {
  return routeRequest(consoleEvent({ url, method, remoteAddress: "127.0.0.1" }))
}

it("serves the local project and reloads a section under the app base with Comments", async () => {
  const page = await entry.fetch(request("/_vitehub/console/"))
  expect(page.status).toBe(200)
  expect(page.headers.get("content-type")).toContain("text/html")
  expect(page.headers.get("cache-control")).toBe("no-store")
  expect(await page.text()).toBe(html.replace("/_vitehub/console/", "./"))
  const nested = await site.fetch(request(base + "orders/42?tab=history"))
  expect(await nested.text()).toBe(html.replace("/_vitehub/console/", "../"))
  const head = await entry.fetch(request(base, "HEAD"))
  expect(head.status).toBe(200)
  expect(await head.text()).toBe("")
  expect((await entry.fetch(request(base, "POST"))).status).toBe(405)
})

it.each(["assets", "assets/orders"])("reloads the project page at %s", async (path) => {
  const page = await entry.fetch(request(base + path))
  expect(page.status).toBe(200)
  expect(page.headers.get("content-type")).toContain("text/html")
})

it("serves a lazy chunk and never sends the page for a missing asset", async () => {
  const chunk = await entry.fetch(request(base + "assets/chunks/editor.js"))
  expect(chunk.status).toBe(200)
  expect(chunk.headers.get("content-type")).toContain("javascript")
  expect(await chunk.text()).toBe("export default 42")
  expect((await entry.fetch(request(base + "assets/missing.js"))).status).toBe(404)
})

it("uses the same keyless dev access and caller policy as the RPC for pages and assets", async () => {
  installConsoleAccess({ mode: "token" })
  expect((await entry.fetch(request(base))).status).toBe(200)
  const remote = routeRequest(consoleEvent({ url: base, remoteAddress: "192.168.1.1" }))
  expect((await entry.fetch(remote)).status).toBe(403)
  vi.stubEnv("VITEHUB_CONSOLE_KEY_CI", Buffer.alloc(32, 1).toString("base64url"))
  expect((await entry.fetch(request(base))).status).toBe(401)
  installConsoleAccess({ mode: "open", authorize: () => false })
  expect((await entry.fetch(request(base + "assets/chunks/editor.js"))).status).toBe(403)
  installConsoleDevelopment(root, false)
  expect((await site.fetch(request(base))).status).toBe(404)
})
