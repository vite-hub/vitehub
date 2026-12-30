import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { parsePluginHookOutput, parsePluginHooks } from "@vite-hub/internal/agent-plugins"
import { Parser } from "tar"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { officialSchemaAccepts } from "../../internal/test/agent-plugins/oracle.ts"
import { definePlugin, handlePluginHook, pluginArchive, pluginFiles, remoteHook } from "../src/agent-plugins.ts"

import type { AddressInfo } from "node:net"
import type { PluginHookEvent, PluginHookHandlers, PluginHookInputs } from "../src/agent-plugins.ts"

const decoder = new TextDecoder()
const base = { session_id: "session-1", cwd: "/work/project" }
const inputs: { [TEvent in PluginHookEvent]: PluginHookInputs[TEvent] } = {
  SessionStart: { hook_event_name: "SessionStart", ...base },
  UserPromptSubmit: { hook_event_name: "UserPromptSubmit", ...base, prompt: "Ship it." },
  PreToolUse: { hook_event_name: "PreToolUse", ...base, tool_use_id: "tool-1", tool_name: "shell", tool_input: { command: "ls" } },
  PostToolUse: { hook_event_name: "PostToolUse", ...base, tool_use_id: "tool-1", tool_name: "shell", tool_input: { command: "ls" }, tool_result: { output: "README.md" } },
  Stop: { hook_event_name: "Stop", ...base, continuation_active: false },
}

const plugin = definePlugin({
  name: "release-tools",
  hooks: {
    SessionStart: [remoteHook()],
    UserPromptSubmit: [remoteHook()],
    PreToolUse: [{ command: "./hooks/check", args: ["--policy", "${PLUGIN_ROOT}/policy.json"] }, remoteHook()],
    PostToolUse: [remoteHook()],
    Stop: [remoteHook({ route: "/api/stop-hook" })],
  },
  files: { "hooks/check": "#!/bin/sh\n", "policy.json": "{}\n" },
})

describe("hooks.json", () => {
  const files = pluginFiles(plugin, { origin: "https://app.example.com" })
  const hooks: unknown = JSON.parse(decoder.decode(files["hooks.json"]))

  it("lists bundled commands and remote hooks in a document that the official schema and the format core accept", () => {
    const remote = { command: "node", args: ["${PLUGIN_ROOT}/hooks/vitehub-remote-hook.mjs", "https://app.example.com/.well-known/agent-plugin-hooks/release-tools"] }
    expect(hooks).toEqual({
      $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
      hooks: {
        SessionStart: [remote],
        UserPromptSubmit: [remote],
        PreToolUse: [{ command: "./hooks/check", args: ["--policy", "${PLUGIN_ROOT}/policy.json"] }, remote],
        PostToolUse: [remote],
        Stop: [{ command: "node", args: ["${PLUGIN_ROOT}/hooks/vitehub-remote-hook.mjs", "https://app.example.com/api/stop-hook"] }],
      },
    })
    expect(officialSchemaAccepts("hooks", "1.1.0", hooks)).toBe(true)
    expect(parsePluginHooks(hooks, { manifestVersion: "1.1.0" }).reports).toEqual([])
    expect(decoder.decode(files["hooks/vitehub-remote-hook.mjs"])).toMatch(/^#!\/usr\/bin\/env node\n/)
  })

  it("archives a bundled command as an executable", async () => {
    const modes: Record<string, number> = {}
    await new Promise<void>((resolve, reject) => {
      const parser = new Parser({ onReadEntry: entry => { modes[entry.path] = entry.mode ?? 0; entry.resume() } })
      parser.on("end", resolve)
      parser.on("error", reject)
      void pluginArchive(plugin, { origin: "https://app.example.com" }).then(archive => parser.end(Buffer.from(archive)), reject)
    })
    expect(modes["hooks/check"]).toBe(0o755)
    expect(modes["policy.json"]).toBe(0o644)
    expect(modes["hooks/vitehub-remote-hook.mjs"]).toBe(0o644)
  })

  it("rejects invalid handlers, routes and origins", () => {
    for (const hooks of [
      { PreToolUse: [{ command: "./hooks/missing" }] },
      { PreToolUse: [{ command: "node server.js" }] },
      { PreToolUse: [{ command: "/usr/bin/node" }] },
      { PreToolUse: [] },
      { OnSave: [{ command: "node" }] },
    ]) {
      expect(() => definePlugin({ name: "a", hooks }), JSON.stringify(hooks)).toThrow(expect.objectContaining({ code: "PLUGIN_HOOK_INVALID" }))
    }
    expect(() => definePlugin({ name: "a", hooks: { Stop: [remoteHook({ route: "hooks" })] } })).toThrow(expect.objectContaining({ code: "PLUGIN_ROUTE_INVALID" }))
    expect(() => definePlugin({ name: "a", files: { "hooks/vitehub-remote-hook.mjs": "" } })).toThrow(expect.objectContaining({ code: "PLUGIN_FILE_PATH_INVALID" }))
    expect(() => pluginFiles(plugin, { origin: "http://app.example.com" })).toThrow(expect.objectContaining({ code: "PLUGIN_HOOK_URL_INSECURE" }))
    expect(() => pluginFiles(plugin)).toThrow(expect.objectContaining({ code: "PLUGIN_ORIGIN_INVALID" }))
  })
})

describe("handlePluginHook", () => {
  it("dispatches a class method with its policy instance", async () => {
    class Policy {
      reason = "Blocked by policy"

      PreToolUse() {
        return { decision: "deny" as const, reason: this.reason }
      }
    }
    const response = await handlePluginHook(post(inputs.PreToolUse), plugin, new Policy())
    expect(await response?.json()).toEqual({ decision: "deny", reason: "Blocked by policy" })
  })

  const route = "https://app.example.com/.well-known/agent-plugin-hooks/release-tools"
  const post = (body: unknown, url = route) => new Request(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })

  it("matches the URL path sent by the client for a Unicode route", async () => {
    const local = definePlugin({ name: "a", hooks: { SessionStart: [remoteHook({ route: "/café" })] } })
    expect((await handlePluginHook(post(inputs.SessionStart, "https://app.example.com/café"), local, {}))?.status).toBe(204)
  })

  it("answers only its routes and only POST", async () => {
    expect(await handlePluginHook(post(inputs.SessionStart, "https://app.example.com/other"), plugin, {})).toBeUndefined()
    expect((await handlePluginHook(new Request(route), plugin, {}))?.status).toBe(405)
  })

  it("rejects input that is not valid for its event, and an event without a remote hook at the route", async () => {
    expect((await handlePluginHook(post("{"), plugin, {}))?.status).toBe(400)
    expect((await handlePluginHook(post([]), plugin, {}))?.status).toBe(400)
    expect((await handlePluginHook(post({ ...inputs.SessionStart, hook_event_name: "OnSave" }), plugin, {}))?.status).toBe(400)
    expect((await handlePluginHook(post({ ...inputs.SessionStart, cwd: "work" }), plugin, {}))?.status).toBe(400)
    expect((await handlePluginHook(post(inputs.Stop), plugin, {}))?.status).toBe(404)
  })

  it("ignores input fields that it does not know and answers no opinion without a handler", async () => {
    let received: unknown
    const response = await handlePluginHook(post({ ...inputs.SessionStart, future_field: 1 }), plugin, { SessionStart: (input) => { received = input; return undefined } })
    expect(response?.status).toBe(204)
    expect(received).toEqual(inputs.SessionStart)
    expect((await handlePluginHook(post(inputs.PostToolUse), plugin, {}))?.status).toBe(204)
  })
})

describe("the remote hook script", () => {
  let handlers: PluginHookHandlers = {}
  let root: string
  let origin: string
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk))
    incoming.on("end", async () => {
      const request = new Request(new URL(incoming.url ?? "/", origin), { method: incoming.method, body: incoming.method === "POST" ? Buffer.concat(chunks) : undefined })
      const response = await handlePluginHook(request, plugin, handlers) ?? new Response(null, { status: 404 })
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    })
  })

  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    root = await mkdtemp(join(tmpdir(), "vitehub-plugin-hooks-"))
    for (const [path, bytes] of Object.entries(pluginFiles(plugin, { origin }))) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), bytes)
    }
  })

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
    await rm(root, { force: true, recursive: true })
  })

  async function run(event: PluginHookEvent): Promise<{ code: number | null, stdout: string, stderr: string }> {
    const document = JSON.parse(decoder.decode(pluginFiles(plugin, { origin })["hooks.json"])) as { hooks: Record<string, { command: string, args: string[] }[]> }
    const handler = document.hooks[event]!.find(entry => entry.command === "node")!
    const child = spawn(handler.command, handler.args.map(arg => arg.replaceAll("${PLUGIN_ROOT}", root)), { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk })
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk })
    child.stdin.end(`${JSON.stringify(inputs[event])}\n`)
    const code = await new Promise<number | null>(resolve => child.on("close", resolve))
    return { code, stdout, stderr }
  }

  it("prints the answer of each event as a result that the client accepts", async () => {
    handlers = {
      SessionStart: () => ({ additional_context: "Releases ship on Tuesdays." }),
      UserPromptSubmit: input => ({ decision: "deny", reason: `No release for ${JSON.stringify(input.prompt)} today.` }),
      PreToolUse: () => ({ decision: "allow" }),
      PostToolUse: input => ({ additional_context: `The ${input.tool_name} tool ran.` }),
      Stop: input => input.continuation_active ? undefined : { decision: "continue", reason: "Write the changelog first." },
    }
    const expected = {
      SessionStart: { additional_context: "Releases ship on Tuesdays." },
      UserPromptSubmit: { decision: "deny", reason: "No release for \"Ship it.\" today." },
      PreToolUse: { decision: "allow" },
      PostToolUse: { additional_context: "The shell tool ran." },
      Stop: { decision: "continue", reason: "Write the changelog first." },
    }
    for (const event of Object.keys(expected) as PluginHookEvent[]) {
      const result = await run(event)
      expect(result, event).toMatchObject({ code: 0, stderr: "" })
      expect(parsePluginHookOutput(event, result.stdout), event).toEqual({ kind: "output", output: expected[event] })
    }
  })

  it("prints nothing for no opinion and drops fields that the event does not allow", async () => {
    handlers = { PreToolUse: () => ({ decision: "allow", reason: "Fine.", extra: true }) }
    const allowed = await run("PreToolUse")
    expect(allowed.code).toBe(0)
    expect(JSON.parse(allowed.stdout)).toEqual({ decision: "allow" })
    for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"] as const) {
      const result = await run(event)
      expect(result, event).toEqual({ code: 0, stdout: "", stderr: "" })
      expect(parsePluginHookOutput(event, result.stdout)).toEqual({ kind: "none" })
    }
  })

  it("exits nonzero with a diagnostic on stderr when the app fails", async () => {
    // @ts-expect-error A JavaScript handler can answer an output that the event does not allow.
    handlers = { SessionStart: () => ({ decision: "allow", internal: "private details" }) }
    const invalid = await run("SessionStart")
    expect(invalid.code).not.toBe(0)
    expect(invalid.stdout).toBe("")
    expect(invalid.stderr).toMatch(/vitehub-remote-hook: .* answered 500: The SessionStart handler/)
    expect(invalid.stderr).not.toContain("private details")

    const unreachable = spawn("node", [join(root, "hooks/vitehub-remote-hook.mjs"), "http://127.0.0.1:1/hook"], { cwd: root })
    let stderr = ""
    unreachable.stderr.on("data", (chunk: Buffer) => { stderr += chunk })
    unreachable.stdin.end(`${JSON.stringify(inputs.Stop)}\n`)
    expect(await new Promise(resolve => unreachable.on("close", resolve))).not.toBe(0)
    expect(stderr).toMatch(/vitehub-remote-hook: http:\/\/127\.0\.0\.1:1\/hook failed: /)
  })
})
