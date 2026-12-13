import { access, copyFile, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { nativeCodex } from "../src/index.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture(scenario = "") {
  const cwd = await mkdtemp(join(tmpdir(), "harness-"))
  cleanup.push(() => rm(cwd, { force: true, recursive: true }))
  const command = join(cwd, "codex")
  const log = join(cwd, "frames")
  await copyFile(new URL("./fixtures/codex.cjs", import.meta.url), command)
  await chmod(command, 0o700)
  const options = {
    command, cwd, threadId: "app", args: ["-c", 'model_provider="fixture"'],
    environment: { PATH: process.env.PATH, GATEWAY: "fixture", CODEX_HOME: cwd, LOG: log, SCENARIO: scenario },
    runtimeMode: "approval-required" as const,
    onConnect({ close }: { close(): Promise<void> }) { cleanup.push(close) },
  }
  return { options, frames: async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line)) }
}

const test = it.skipIf(process.platform === "win32")

test("inspects auth, quota windows and model names without starting a thread", async () => {
  const { options, frames } = await fixture()
  expect(await nativeCodex.inspect(options)).toMatchObject({
    auth: { status: "authenticated" }, models: [{ slug: "fixture", aliases: ["model"] }, { slug: "other" }],
    usageLimits: { windows: [{ kind: "session", usedPercent: 35, resetsAt: new Date(1900000000000).toISOString() }, { kind: "weekly", usedPercent: 100 }] },
  })
  expect((await frames()).map(frame => frame.method)).not.toContain("thread/start")
})

test("passes inline images, MCP headers and Skill roots and steers only the current turn", async () => {
  const { options, frames } = await fixture()
  const session = await nativeCodex.open({
    ...options, cursor: "thread", skillRoots: [options.cwd],
    mcp: async () => ({ endpoint: "http://localhost/mcp", authorizationHeader: "Bearer fixture" }),
  })
  expect(session.resumed).toBe(true)
  await writeFile(join(session.attachmentsDirectory, "pic.png"), "image")
  const turn = await session.start({ text: "Hello", attachments: [{ id: "pic", type: "image", name: "test", mimeType: "image/png", sizeBytes: 5 }] })
  expect(await turn.steer("more")).toBe("accepted")
  expect(await turn.steer("late")).toBe("unavailable")
  const events = []
  for await (const event of turn.events) {
    events.push(event)
    if (event.type === "approval") await turn.respond(event.id, { approved: false })
    if (event.type === "input") await turn.respond(event.id, { answers: { scope: "workspace" } })
  }
  expect(events).toMatchObject([
    { type: "text", text: "Checking", phase: "commentary" },
    { type: "approval", id: "7" }, { type: "decision", approved: false },
    { type: "input", id: "q" }, { type: "answered", answers: { scope: "workspace" } },
    { type: "tool-start", name: "lookup", input: { scope: "workspace" } },
    { type: "tool-end", output: "ok", durationMs: 42 },
    { type: "reasoning", text: "Thinking" }, { type: "text", text: "Ready", phase: "final" },
    { type: "usage", scope: "response", responseId: "r2", tokens: { inputTokens: 10, outputTokens: 4, usedTokens: 14, totalProcessedTokens: 28, cachedInputTokens: 2, cacheCreationTokens: 3, reasoningOutputTokens: 1 } },
    { type: "terminal", outcome: "completed" },
  ])
  expect(await turn.steer("after")).toBe("unavailable")
  const wire = await frames()
  expect(wire.filter(frame => frame.method === "turn/start")).toHaveLength(1)
  expect(wire.filter(frame => frame.method === "turn/steer")).toHaveLength(2)
  expect(wire).toEqual(expect.arrayContaining([
    { args: ["app-server", ...options.args], gateway: "fixture", home: options.cwd },
    expect.objectContaining({ method: "skills/extraRoots/set", params: { extraRoots: [options.cwd] } }),
    expect.objectContaining({ method: "thread/resume", params: expect.objectContaining({ config: { mcp_servers: { "t3-code": { url: "http://localhost/mcp", http_headers: { Authorization: "Bearer fixture" } } } } }) }),
    expect.objectContaining({ method: "turn/start", params: expect.objectContaining({ input: [expect.objectContaining({ text: "Hello" }), { type: "image", url: "data:image/png;base64,aW1hZ2U=" }], sandboxPolicy: { type: "readOnly" }, approvalPolicy: "untrusted" }) }),
    expect.objectContaining({ method: "turn/steer", params: expect.objectContaining({ expectedTurnId: "active" }) }),
    { id: 7, result: { decision: "decline" } },
    { id: "q", result: { answers: { scope: { answers: ["workspace"] } } } },
  ]))
})

test("starts fresh on a missing rollout and can still interrupt after the caller aborts", async () => {
  const { options, frames } = await fixture("interrupt")
  const controller = new AbortController()
  const sandboxPolicy = { type: "workspaceWrite", networkAccess: true }
  const session = await nativeCodex.open({ ...options, signal: controller.signal, runtimeMode: "auto-accept-edits", sandboxPolicy, approvalPolicy: "never", cursor: "missing" })
  expect(session.resumed).toBe(false)
  const turn = await session.start({ text: "Hello" })
  controller.abort()
  await turn.interrupt()
  let last
  for await (const event of turn.events) last = event
  expect(last).toMatchObject({ type: "terminal", outcome: "aborted" })
  expect((await frames()).find(frame => frame.method === "turn/start").params).toMatchObject({ approvalPolicy: "never", sandboxPolicy })
  await session.close()
  await expect(access(session.attachmentsDirectory)).rejects.toMatchObject({ code: "ENOENT" })
})

test("does not replace a busy thread or replay a disconnected launch", async () => {
  for (const scenario of ["busy", "disconnect"]) {
    const { options, frames } = await fixture(scenario)
    await expect(nativeCodex.open({ ...options, cursor: "busy" })).rejects.toThrow(scenario === "busy" ? "busy" : "disconnected")
    expect((await frames()).map(frame => frame.method)).not.toContain("thread/start")
  }
})
