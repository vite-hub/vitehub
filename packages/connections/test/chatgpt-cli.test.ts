import { chmod, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { expect, it } from "vitest"
import { chatgpt } from "../src/chatgpt.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createStore } from "./helpers.ts"
import { tempDir, writeFiles } from "./support/fs.ts"
import { createCliHarness } from "./support/http.ts"
import { openChatGPTFake } from "./support/runtime.ts"

it("signs in through the browser callback and transfers a protected file without printing credentials", async () => {
  const fake = await openChatGPTFake()
  const directory = await tempDir("chatgpt-cli-", ".vitest-tmp")
  const path = join(directory, "grant.json")
  const definitions = { chatgpt: defineConnection({ provider: chatgpt({ appName: "CLI test" }), access: { "agent:assistant": { read: true } } }) }
  let runtime = createConnectionsRuntime({ definitions, store: createStore(), fetch: fake.fetch })
  let callbackUrl: URL | undefined
  const cli = createCliHarness({
    openBrowser: async (url: string) => {
      callbackUrl = await fake.callback(url)
      expect((await fetch(callbackUrl)).status).toBe(200)
    },
    runtime: () => runtime,
    timeout: 5,
    url: "http://localhost:3000",
  })
  const run = (command: string, args: string[] = []) => cli.run(command, ["chatgpt", ...args])
  expect(await run("connect")).toBe(0)
  expect(cli.output.stdout).toContain("test@example.com")
  expect(callbackUrl).toBeDefined()
  await expect(fetch(callbackUrl!)).rejects.toThrow()
  expect(await run("inspect")).toBe(0)
  expect(cli.output.stdout).toContain("plan: enabled")
  expect(cli.output.stdout).toContain("expires:")
  expect(cli.output.stdout).toContain("host: urn:uuid:")
  expect(await run("models")).toBe(0)
  expect(cli.output.stdout).toContain("gpt-6.1-sol")
  expect(cli.output.stdout).not.toContain("Hidden")
  const sourceHost = (await runtime.inspect("chatgpt")).chatgpt?.hostId
  expect(await run("export", ["--file", path])).toBe(0)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  const sourceStatus = (await runtime.inspect("chatgpt")).status
  expect(sourceStatus).toBe("reauth_required")
  runtime = createConnectionsRuntime({ definitions, store: createStore(), fetch: fake.fetch })
  await chmod(path, 0o644)
  expect(await run("import", ["--file", path])).toBe(1)
  expect(fake.state.refreshes).toBe(0)
  await chmod(path, 0o600)
  expect(await run("import", ["--file", path])).toBe(0)
  expect((await runtime.inspect("chatgpt")).chatgpt?.hostId).not.toBe(sourceHost)
  expect(fake.state.refreshes).toBe(1)
  expect(await run("revoke", ["--yes"])).toBe(0)
  expect(fake.state.revoked).toBe(1)
  const credential: Record<string, string> = JSON.parse(await readFile(path, "utf8"))
  for (const key of ["access_token", "refresh_token", "id_token"]) expect(cli.output.stdout + cli.output.stderr).not.toContain(credential[key])
})

it("says at sign-in when the app has no Codex for the ChatGPT gateway", async () => {
  const root = await tempDir("chatgpt-codex-")
  const connection = { actions: [], credential: "chatgpt", chatgpt: { hostId: "urn:uuid:host", plan: "enabled" }, name: "chatgpt", provider: "chatgpt", scopes: { declared: [], granted: [], missing: [] }, status: "connected" }
  const fetch = (async () => Response.json({ connection })) as typeof globalThis.fetch
  const inspect = async (url: string) => {
    const cli = createCliHarness({ fetch, rootDir: root, url })
    expect(await cli.run("inspect", ["chatgpt"])).toBe(0)
    return cli.output.stderr
  }
  const warning = "Codex is not installed in this app, so an Agent with the ChatGPT gateway cannot answer. Run `pnpm add @openai/codex`, then restart the server. The gateway does not use a codex command from PATH.\n"
  expect(await inspect("http://127.0.0.1:4741")).toBe(warning)
  expect(await inspect("https://app.example.com")).toBe("")
  await writeFiles(root, {
    "package.json": JSON.stringify({ name: "app", private: true }),
    "node_modules/@openai/codex/package.json": JSON.stringify({ name: "@openai/codex", version: "0.164.0" }),
    "node_modules/@openai/codex/bin/codex.js": "",
  })
  expect(await inspect("http://127.0.0.1:4741")).toBe("")
})
