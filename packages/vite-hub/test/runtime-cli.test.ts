import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

import { afterEach, expect, it } from "vitest"
import { operationRpcReply, operationRpcRequest } from "./support/operation-rpc.ts"

const execFileAsync = promisify(execFile)
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url))
const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const task of cleanup.splice(0)) await task()
})

it.each(["leading", "between", "trailing"])("runs connections commands without loading the project (%s URL)", async (position) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-connections-cli-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "vite.config.mjs"), "throw new Error('the project config was loaded')\n")
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ connections: [] }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  cleanup.push(() => new Promise(resolve => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The test server has no port.")

  const url = `http://127.0.0.1:${address.port}`
  const args = position === "leading" ? ["--url", url, "connections", "list"]
    : position === "between" ? ["connections", `--url=${url}`, "list"] : ["connections", "list", "--url", url]
  const { stdout } = await execFileAsync(process.execPath, [bin, ...args], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 10_000,
  })

  expect(stdout).toBe("No Connections found.\n")
  expect(requests).toEqual(["POST /_vitehub/connections"])
})

it("runs agent emulator against VITEHUB_EMULATE_URL from an empty directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-emulator-cli-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    const body = request.url === "/_ai/rules" ? { rules: [], strict: false } : []
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  cleanup.push(() => new Promise(resolve => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The test server has no port.")
  const url = `http://127.0.0.1:${address.port}`

  const { stdout } = await execFileAsync(process.execPath, [bin, "agent", "emulator", "--json"], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1", VITEHUB_EMULATE_URL: url },
    timeout: 10_000,
  })

  expect(JSON.parse(stdout)).toEqual({ calls: [], rules: { rules: [], strict: false }, url })
  expect(requests.sort()).toEqual(["GET /_ai/calls", "GET /_ai/rules"])
})

it("loads the project for agent emulator without an explicit emulator, and not with --url", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-emulator-project-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "vite.config.mjs"), "throw new Error('the project config was loaded')\n")
  let url = ""
  const server = createServer((request, response) => {
    const body = request.url === "/_ai/rules" ? { rules: [], strict: false } : request.url === "/_ai/calls" ? [] : { emulator: { url } }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  cleanup.push(() => new Promise(resolve => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The test server has no port.")
  url = `http://127.0.0.1:${address.port}`
  const { VITEHUB_EMULATE_URL: _unset, ...env } = process.env

  const discovery = execFileAsync(process.execPath, [bin, "agent", "emulator", "--json"], { cwd: root, env: { ...env, NO_COLOR: "1" }, timeout: 10_000 })
  await expect(discovery).rejects.toMatchObject({ stderr: expect.stringContaining("the project config was loaded") })

  const { stdout } = await execFileAsync(process.execPath, [bin, "agent", "emulator", "--json", "--url", url], { cwd: root, env: { ...env, NO_COLOR: "1" }, timeout: 10_000 })
  expect(JSON.parse(stdout)).toMatchObject({ url })
  const leading = await execFileAsync(process.execPath, [bin, `--url=${url}`, "agent", "emulator", "--json"], { cwd: root, env: { ...env, NO_COLOR: "1" }, timeout: 10_000 })
  expect(JSON.parse(leading.stdout)).toMatchObject({ url })
  const fromEnv = await execFileAsync(process.execPath, [bin, "agent", "emulator", "--json"], { cwd: root, env: { ...env, NO_COLOR: "1", VITEHUB_EMULATE_URL: url }, timeout: 10_000 })
  expect(JSON.parse(fromEnv.stdout)).toMatchObject({ url })
})

it("runs kv commands against the running app without loading the project", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-kv-cli-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  await writeFile(join(root, "vite.config.mjs"), "throw new Error('the project config was loaded')\n")
  const bodies: unknown[] = []
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk: Buffer) => { body += chunk.toString() })
    request.on("end", () => {
      bodies.push(operationRpcRequest(`http://localhost${request.url}`, body))
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(operationRpcReply(`http://localhost${request.url}`, { ok: true, value: { exists: true, key: "greeting", store: "default" } })))
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  cleanup.push(() => new Promise(resolve => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The test server has no port.")

  const { stdout } = await execFileAsync(process.execPath, [bin, "kv", "has", "greeting", "--json", "--url", `http://127.0.0.1:${address.port}`], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 10_000,
  })

  expect(JSON.parse(stdout)).toEqual({ exists: true, key: "greeting", store: "default" })
  expect(bodies).toEqual([{ input: { key: "greeting" }, operation: "kv.has" }])
})

it("runs agent eval in a directory without a Vite or Nuxt config", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-eval-cli-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  await mkdir(join(root, "node_modules"))
  await symlink(fileURLToPath(new URL("..", import.meta.url)), join(root, "node_modules", "vite-hub"), "dir")
  await writeFile(join(root, "hello.eval.ts"), [
    `import { defineAgent } from "vite-hub/agent"`,
    `import { defineEval, textContains } from "vite-hub/agent/eval"`,
    ``,
    `export default defineEval({`,
    `  agent: defineAgent({ driver: { run: () => "hello from a bare folder" } }),`,
    `  scenarios: [{ name: "greets", input: { prompt: "Say hello" }, scorers: [textContains("bare folder")] }],`,
    `})`,
    ``,
  ].join("\n"))

  await execFileAsync(process.execPath, [bin, "agent", "eval", "hello.eval.ts", "--output", "result.json", "--no-cache"], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 60_000,
  })

  const result = JSON.parse(await readFile(join(root, "result.json"), "utf8"))
  expect(result.suites).toHaveLength(1)
  expect(result.suites[0]).toMatchObject({ averageScore: 1, name: "hello", status: "success" })
  expect(result.suites[0].evals[0].output.text).toBe("hello from a bare folder")
}, 90_000)
