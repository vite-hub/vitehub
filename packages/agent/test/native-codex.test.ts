import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cliproxy } from "@vite-hub/gateways"
import { expect, it } from "vitest"
import { codexDriver, defineAgent, runAgent } from "../src/index.ts"
import { driverHarness } from "../src/internal/driver-harness.ts"
import { openProviderSessionStore } from "../src/internal/provider-session-store.ts"
import { providerNativeThreadId } from "../src/internal/provider-session-cursor.ts"
import { readAgentSession } from "../src/sessions.ts"

it.skipIf(process.platform === "win32")("runs Codex through a launcher and keeps the final answer and response partitions in the session log", async () => {
  const root = await mkdtemp(join(tmpdir(), "native-codex-"))
  const sessionLog = join(root, "events.jsonl")
  const command = join(root, "runner.cjs")
  try {
    await writeFile(command, `#!${process.execPath}
const send = data => console.log(JSON.stringify(data))
const event = (method, params) => send({ method, params: { threadId: "native", turnId: "turn", ...params } })
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  if (method === "initialize") return send({ id, result: {} })
  if (method === "account/read") return send({ id, result: { account: { type: "chatgpt" } } })
  if (method === "account/rateLimits/read") return send({ id, result: { rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300 } } } })
  if (method === "model/list") return send({ id, result: { data: [{ id: "gpt-5.4" }] } })
  if (method === "thread/start") {
    const args = process.argv.slice(2)
    if (args.slice(0, 3).join(" ") !== "host codex app-server") throw new Error("Missing launcher arguments")
    if (!args.includes('model_providers.vitehub.base_url="https://proxy.example/v1"')) throw new Error("Missing gateway route")
    if (!args.includes('model_providers.vitehub.env_http_headers={"CF-Access-Client-Id"="VITEHUB_GATEWAY_HEADER_0"}')) throw new Error("Missing header")
    if (process.env.VITEHUB_GATEWAY_HEADER_0 !== "client-id" || process.env.VITEHUB_GATEWAY_API_KEY !== "proxy-key") throw new Error("Missing gateway environment")
    if (args.some(arg => arg.includes("proxy-key") || arg.includes("client-id"))) throw new Error("Secret in launch arguments")
    return send({ id, result: { thread: { id: "native" } } })
  }
  if (method !== "turn/start") throw new Error(method)
  send({ id, result: { turn: { id: "turn" } } })
  event("item/completed", { item: { id: "prompt", type: "userMessage", content: [{ type: "text", text: "Hello" }] } })
  event("item/completed", { item: { id: "patch", type: "fileChange", status: "completed", changes: [
    { path: "README.md", kind: { type: "add" }, diff: "hello\\n" },
    { path: "app.ts", kind: { type: "update", movePath: null }, diff: "@@ -1 +1 @@\\n-before\\n+after\\n" },
  ] } })
  for (const [phase, text] of [["commentary", "Checking"], ["final_answer", "Ready"]]) {
    event("item/completed", { item: { id: phase, type: "agentMessage", phase, text } })
  }
  for (const n of [1, 1, 2]) {
    const usage = count => ({ inputTokens: 10*count, outputTokens: 4*count, totalTokens: 14*count, cachedInputTokens: 2*count, reasoningOutputTokens: count })
    event("thread/tokenUsage/updated", { tokenUsage: { last: usage(1), total: usage(n + 10) } })
  }
  event("turn/completed", { turn: { id: "turn", status: "completed" } })
})
`, { mode: 0o700 })
    const agent = defineAgent({ runtime: false, driver: codexDriver({
      gateway: cliproxy({ url: "https://proxy.example", apiKey: "proxy-key", headers: { "CF-Access-Client-Id": "client-id" } }),
      launch: { command, args: ["host", "codex"] }, sessionLog, model: "gpt-5.4",
    }) })
    const [error, result] = await runAgent(agent, { prompt: "Hello", timeout: 10_000 })
    expect(error).toBeUndefined()
    expect(result?.text).toBe("Ready")
    expect(readAgentSession("codex", await readFile(sessionLog, "utf8"))).toMatchObject({
      status: "completed", prompt: "Hello", text: "Ready",
      steps: [
        { kind: "change", output: { item: { type: "fileChange", changes: [
          { path: "README.md", kind: "add", diff: "@@ -0,0 +1,1 @@\n+hello\n" },
          { path: "app.ts", kind: "update", diff: "@@ -1 +1 @@\n-before\n+after\n" },
        ] } } },
        { phase: "commentary", text: "Checking" },
        { phase: "final", text: "Ready" },
      ],
      usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28, cachedInputTokens: 4, reasoningTokens: 2 },
    })
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})

it.runIf(Boolean(process.env.VITEHUB_TEST_REAL_CODEX))("resumes a SQLite cursor across a legacy and a native snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-resume-"))
  const server = createServer((request, response) => {
    request.resume()
    response.writeHead(200, { "content-type": "text/event-stream" })
    const item = { type: "message", role: "assistant", id: "msg", phase: "final_answer", content: [{ type: "output_text", text: "Ready" }] }
    const events = [
      { type: "response.created", response: { id: "r1" } },
      { type: "response.output_item.added", item: { ...item, content: [] } },
      { type: "response.output_text.delta", delta: "Ready" },
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { id: "r1", status: "completed", output: [item] } },
    ]
    for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    response.end()
  })
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing test server address")
    const store = await openProviderSessionStore(join(root, "sessions.db"), "app", "codex")
    let nativeId
    for (const step of ["seed", "legacy", "native"]) {
      const cursor = (await store.consume())?.cursor
      const session = await driverHarness("codex").open({
        cwd: root, threadId: "app", cursor, runtimeMode: "approval-required", model: "gpt-5.4",
        environment: { HOME: root, PATH: process.env.PATH, CODEX_HOME: root },
        settings: { homePath: root, launchArgs: `-c 'features.plugins=false' -c 'model_provider="fixture"' -c 'model_providers.fixture={name="fixture",base_url="http://127.0.0.1:${address.port}/v1",wire_api="responses"}'` },
        onConnect() {},
      })
      try {
        expect(session.resumed).toBe(cursor !== undefined)
        nativeId ??= providerNativeThreadId(session.cursor)
        expect(nativeId).toBeTruthy()
        expect(providerNativeThreadId(session.cursor)).toBe(nativeId)
        const turn = await session.start({ text: "Hello" })
        let outcome
        for await (const event of turn.events) {
          if (event.type === "terminal") outcome = event.outcome
        }
        expect(outcome).toBe("completed")
        await store.commit({ cursor: step === "seed" ? { providerThread: { nativeThreadRef: { nativeId } } } : session.cursor })
      }
      finally {
        await session.close()
      }
    }
  }
  finally {
    server.close()
    await rm(root, { force: true, recursive: true })
  }
}, 60_000)

it.runIf(Boolean(process.env.VITEHUB_TEST_REAL_CODEX))("resumes the thread of a turn after Codex was killed in that turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-killed-"))
  const pidFile = join(root, "pid")
  const launcher = join(root, "codex.sh")
  await writeFile(launcher, `#!/bin/sh\necho $$ > ${pidFile}\nexec codex "$@"\n`, { mode: 0o700 })
  const requests: string[] = []
  const item = { type: "message", role: "assistant", id: "msg", phase: "final_answer", content: [{ type: "output_text", text: "Ready" }] }
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    requests.push(body)
    response.writeHead(200, { "content-type": "text/event-stream" })
    const events = [
      { type: "response.created", response: { id: "r1" } },
      { type: "response.output_item.added", item: { ...item, content: [] } },
      { type: "response.output_text.delta", delta: "Ready" },
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { id: "r1", status: "completed", output: [item] } },
    ]
    for (const event of events.slice(0, requests.length === 1 ? 3 : events.length)) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    if (requests.length > 1) response.end()
  })
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing test server address")
    const store = await openProviderSessionStore(join(root, "sessions.db"), "app", "codex")
    const open = async (cursor?: unknown) => await driverHarness("codex").open({
      cwd: root, threadId: "app", cursor, runtimeMode: "approval-required", model: "gpt-5.4",
      environment: { HOME: root, PATH: process.env.PATH, CODEX_HOME: root },
      settings: { binaryPath: launcher, homePath: root, launchArgs: `-c 'model_provider="fixture"' -c 'model_providers.fixture={name="fixture",base_url="http://127.0.0.1:${address.port}/v1",wire_api="responses"}'` },
      onConnect() {},
    })
    const killed = await open()
    await store.begin({ cursor: killed.cursor }, "first")
    const first = await killed.start({ text: "Remember the word marmalade" })
    for await (const event of first.events) {
      if (event.type === "text") break
    }
    process.kill(Number(await readFile(pidFile, "utf8")), "SIGKILL")
    await killed.close()

    const cursor = (await store.consume("first#vitehub-retry"))?.cursor
    expect(cursor).toBe(killed.cursor)
    const session = await open(cursor)
    try {
      expect(session.resumed).toBe(true)
      const turn = await session.start({ text: "Continue" })
      let outcome
      for await (const event of turn.events) {
        if (event.type === "terminal") outcome = event.outcome
      }
      expect(outcome).toBe("completed")
      expect(requests).toHaveLength(2)
      expect(requests[1]).toContain("Remember the word marmalade")
    }
    finally {
      await session.close()
    }
  }
  finally {
    server.closeAllConnections()
    server.close()
    await rm(root, { force: true, recursive: true })
  }
}, 60_000)
