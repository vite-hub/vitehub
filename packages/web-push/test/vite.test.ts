import { access, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { hubWebPush } from "../src/vite.ts"

async function configure(auth: boolean) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-web-push-"))
  const config = { base: "/docs/", root }
  const hook = Object(hubWebPush({ auth }).config)
  await hook.handler.call({}, config, { command: "build", mode: "test" })
  return { config: JSON.stringify(config), directory: join(root, ".vitehub/nitro/web-push") }
}

it("adds the browser routes and ends subscriptions with their session when Auth is on", async () => {
  const { config, directory } = await configure(true)
  for (const path of ["status", "subscription", "worker.js"]) expect(config).toContain(`/_vitehub/web-push/${path}`)
  expect(await readFile(join(directory, "plugin.mjs"), "utf8")).toContain("onlyActiveSessions: true")
})

it("adds only the server API without Auth", async () => {
  const { config, directory } = await configure(false)
  expect(config).not.toContain("/_vitehub/web-push/")
  expect(await readFile(join(directory, "plugin.mjs"), "utf8")).not.toContain("#vitehub/auth")
  await expect(access(join(directory, "handler.mjs"))).rejects.toThrow()
})
