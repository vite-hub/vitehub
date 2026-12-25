import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { afterEach, expect, it, vi } from "vitest"

import { setFlagChoice, useFlags } from "../src/index.ts"
import { handleFlagsRequest } from "../src/runtime.ts"
import { hubFlags, renderFlagsInstall } from "../src/vite.ts"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

it("adds the Flags tables for server/flags.ts in the server folders of the Database context", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-"))
  roots.push(root)
  mkdirSync(join(root, "app/server"), { recursive: true })
  writeFileSync(join(root, "app/server/flags.ts"), "export default {}\n")
  const tables = await hubFlags({ database: true }).vitehub.databases({ projectRoot: root, serverDirs: ["app/server"] })
  expect(tables).toEqual([expect.objectContaining({ name: "flags", dialect: "sqlite" })])
})

it("reports a session store that Auth cannot read as a server error, not as a visitor who is not signed in", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-"))
  roots.push(root)
  const source = (name: string) => JSON.stringify(fileURLToPath(new URL(`../src/${name}`, import.meta.url)))
  writeFileSync(join(root, "auth-definition.mjs"), "export default {}\n")
  writeFileSync(join(root, "auth.mjs"), "export const withAnonymousAuthorization = () => async request => request.headers.has(\"authorization\") ? new Response(null, { status: 403 }) : new Response(\"session store down\", { status: 503 })\n")
  writeFileSync(join(root, "databases.mjs"), [
    "import { createClient } from \"@libsql/client\"",
    "import { drizzle } from \"drizzle-orm/libsql\"",
    `import { flagsTables } from ${source("database.ts")}`,
    "const client = createClient({ url: \":memory:\" })",
    "await client.executeMultiple(`${flagsTables.join(\";\\n\")};`)",
    "const db = drizzle({ client })",
    "export const useDatabase = () => ({ db })",
  ].join("\n"))
  writeFileSync(join(root, "flags.mjs"), `import { defineFlags } from ${source("index.ts")}\nexport default defineFlags({ newEditor: { default: false, public: true, userChoice: true } })\n`)
  const install = renderFlagsInstall(join(root, "flags.mjs"), {
    auth: true,
    imports: { auth: join(root, "auth.mjs"), database: "", databases: join(root, "databases.mjs"), operations: "", runtime: fileURLToPath(new URL("../src/runtime.ts", import.meta.url)), types: "" },
  }).replace("#vitehub/auth/definition", join(root, "auth-definition.mjs"))
  writeFileSync(join(root, "install.mjs"), install)
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  await import(pathToFileURL(join(root, "install.mjs")).href)
  const request = new Request("https://app.test/")

  const [error] = await setFlagChoice(request, "newEditor", true)
  expect(error).toMatchObject({ code: "FLAGS_USER_FAILED", status: 503 })
  expect(error?.cause).toMatchObject({ status: 503 })
  await expect(useFlags(request)).resolves.toMatchObject({ newEditor: false })
  expect(log).toHaveBeenCalledWith(expect.stringContaining("could not read the signed-in user"), expect.objectContaining({ code: "FLAGS_USER_FAILED" }))
  const response = await handleFlagsRequest(new Request("https://app.test/_vitehub/flags"))
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ code: "FLAGS_USER_FAILED" })
  const refused = new Request("https://app.test/_vitehub/flags", { headers: { authorization: "Bearer invalid" } })
  expect((await setFlagChoice(refused, "newEditor", true))[0]?.status).toBe(403)
  expect((await handleFlagsRequest(refused)).status).toBe(403)
  log.mockRestore()
})

it("gives the Vue client the base path of the app", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-"))
  roots.push(root)
  mkdirSync(join(root, "server"), { recursive: true })
  writeFileSync(join(root, "server/flags.ts"), "export default {}\n")
  const config: Record<string, unknown> = { base: "/portal/", root }
  const plugin = hubFlags({ database: true })
  const hook = plugin.config as { handler: (config: object, env: { command: "build", mode: string }) => Promise<void> }
  await hook.handler(config, { command: "build", mode: "production" })
  expect(config.define).toMatchObject({ __VITEHUB_APP_BASE_URL__: JSON.stringify("/portal/") })
})

it("keeps served Flags files stable across repeat configuration and CLI discovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-"))
  roots.push(root)
  mkdirSync(join(root, "server"), { recursive: true })
  writeFileSync(join(root, "server/flags.ts"), "export default {}\n")
  const configure = async (command: "build" | "serve", extra: Record<string, unknown> = {}, auth = false) => {
    const hook = hubFlags({ database: true, auth }).config as { handler: (config: object, env: { command: "build" | "serve", mode: string }) => Promise<void> }
    await hook.handler({ root, ...extra }, { command, mode: command === "serve" ? "development" : "production" })
  }
  const discovery = { vitehubCliDiscovery: true }
  const types = join(root, ".vitehub/flags.d.ts")
  await configure("build", discovery)
  expect(existsSync(types)).toBe(true)
  await configure("serve")
  const files = ["nitro/flags/install.mjs", "nitro/flags/route.mjs", "nitro/flags/plugin.mjs", "flags.d.ts"].map(name => join(root, ".vitehub", name))
  const served = files.map(file => readFileSync(file, "utf8"))
  const past = new Date(1_700_000_000_000)
  for (const file of files) utimesSync(file, past, past)
  await configure("serve")
  await configure("build", { vitehubCliDiscovery: true })
  expect(files.map(file => statSync(file).mtimeMs)).toEqual(files.map(() => past.getTime()))
  await configure("build", discovery, true)
  const cliDirectory = join(root, ".vitehub/cli/nitro/flags")
  expect(readFileSync(join(cliDirectory, "install.mjs"), "utf8")).not.toBe(served[0])
  expect(files.map(file => readFileSync(file, "utf8"))).toEqual(served)
  expect(files.map(file => statSync(file).mtimeMs)).toEqual(files.map(() => past.getTime()))
  rmSync(join(root, "server/flags.ts"))
  await configure("build", discovery)
  expect(existsSync(cliDirectory)).toBe(false)
  expect(existsSync(types)).toBe(false)
  expect(files.slice(0, 3).map(file => readFileSync(file, "utf8"))).toEqual(served.slice(0, 3))
})
