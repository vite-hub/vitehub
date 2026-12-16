import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createOperationRegistry, defineOperation } from "@vite-hub/internal/operations"

import { assertUniqueOperationNames } from "../src/console/build.ts"
import { loadConsoleOperations } from "../src/console/operation-modules.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleRuntime } from "../src/console/runtime/server/runtime.ts"
import { consoleOperationRegistry as installedRegistry, installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsoleProjectRoot } from "../src/console/runtime/server/project-root.ts"
import consoleRpcHandler, { consoleOperationRegistry } from "../src/console/runtime/server/rpc.ts"
import { callOperation, installedOperationRegistry, installOperationRegistryLoader, operationRootHeader, projectRootHash } from "@vite-hub/internal/operations"
import { consoleForwardCaller } from "../../console/src/caller.ts"
import { forwardProjectRequest } from "../../console/src/forward.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { signedConsoleAccess } from "./support/console-signature.ts"
import { operationResultOf, operationRpcResponseResult } from "./support/operation-rpc.ts"

import type { OperationRegistry } from "@vite-hub/internal/operations"

const greet = defineOperation({
  description: "Greet someone.",
  input: v.strictObject({ name: v.string() }),
  kind: "read",
  mcp: { catalog: true },
  name: "fixture.greet",
  run: ({ name }, { app, caller }) => ({ caller, greeting: `Hello ${name}`, user: app.user?.id ?? null }),
  section: "fixture",
})

const secret = defineOperation({
  description: "Fail with a diagnostic.",
  input: v.strictObject({}),
  kind: "write",
  mcp: { catalog: true },
  name: "fixture.fail",
  report: () => "Failed.",
  run: () => {
    throw Object.assign(new Error("Nothing to do."), { code: "FIXTURE_R0001", fix: "Create one first.", status: 409 })
  },
  section: "fixture",
})

let signAs: ((request: Request) => Promise<Request>) | undefined

async function call(operation: string, input: unknown = {}, headers: Record<string, string> = {}, url = "http://vitehub.local/_vitehub/rpc", remoteAddress: string | null = "127.0.0.1") {
  const request = new Request(`${url}/${operation}`, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1", ...headers },
    method: "POST",
  })
  return handleConsoleRpcRequest(signAs ? await signAs(request) : request, { remoteAddress: remoteAddress ?? undefined })
}

async function signedCalls(user?: { id: string }): Promise<() => void> {
  const signer = await signedConsoleAccess()
  signAs = request => signer.sign(request, user)
  return () => {
    signAs = undefined
    signer.restore()
  }
}

afterEach(() => {
  signAs = undefined
  vi.unstubAllEnvs()
  installConsoleDevelopment("/work/app", false)
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
  installConsoleSections("/work/app", [])
})

describe("operations that run app code", () => {
  const start = defineOperation({
    description: "Start a job.",
    input: v.strictObject({}),
    invoke: true,
    kind: "write",
    mcp: { catalog: true },
    name: "fixture.start",
    report: () => "Started a job.",
    run: () => ({ started: true }),
    section: "fixture",
  })

  it("registers them only when console.invoke is on", async () => {
    installConsoleOperations([{ operations: [greet, start], plugin: "fixture-plugin" }], { invoke: false })
    expect(consoleOperationRegistry().operations.map(operation => operation.name)).toEqual(expect.arrayContaining(["fixture.greet"]))
    expect(consoleOperationRegistry().get("fixture.start")).toBeUndefined()
    const refused = await call("fixture.start")
    expect(refused.status).toBe(404)

    installConsoleOperations([{ operations: [greet, start], plugin: "fixture-plugin" }], { invoke: true })
    expect(consoleOperationRegistry().get("fixture.start")).toBeDefined()
    await expect(operationRpcResponseResult(await call("fixture.start"))).resolves.toEqual({ ok: true, value: { started: true } })
  })

  it("names an operation without a name from the path of its file", async () => {
    const hello = defineOperation({ description: "Say hello.", input: v.strictObject({}), kind: "read", mcp: { catalog: true }, run: () => "hello" })
    installConsoleOperations([{ operations: hello, path: "fixture/hello", plugin: "app" }])
    expect(consoleOperationRegistry().get("fixture.hello")).toMatchObject({ section: "fixture" })
    await expect(operationRpcResponseResult(await call("fixture.hello"))).resolves.toEqual({ ok: true, value: "hello" })
  })

  it("hands them the request event, the Request with its Standard Context, for app hooks that read its session", async () => {
    let seen: unknown
    const probe = defineOperation({
      description: "Keep the event.",
      input: v.strictObject({}),
      kind: "read",
      mcp: { catalog: true },
      name: "fixture.event",
      run: (_input, { app }) => {
        seen = app.event
        return null
      },
      section: "fixture",
    })
    installConsoleSections("/work/app", ["fixture"])
    installConsoleOperations([{ operations: [probe], plugin: "fixture-plugin" }])
    const response = await consoleRpcHandler.fetch(new Request("http://vitehub.local/_vitehub/rpc/fixture.event", {
      body: JSON.stringify({}),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1", cookie: "sid=ada" },
      method: "POST",
    }))
    expect(response.status).toBe(200)
    expect(seen).toBeInstanceOf(Request)
    expect(seen).toHaveProperty("~standard")
    expect((seen as Request).headers.get("cookie")).toBe("sid=ada")
  })

  async function advertised(): Promise<unknown> {
    const response = await call("sections.list")
    expect(response.status).toBe(200)
    return ((await operationRpcResponseResult(response)) as { value: { operations?: string[] } }).value.operations
  }

  it("tells the pages which of them this access may run, so they hide the rest", async () => {
    installConsoleOperations([{ operations: [greet, start], plugin: "fixture-plugin" }], { invoke: true })
    expect(await advertised()).toEqual(["fixture.start"])

    installConsoleAccess({ authorize: () => ({ sections: ["fixture:read"] }), mode: "open" })
    expect(await advertised()).toBeUndefined()

    installConsoleAccess({ mode: "open" })
    installConsoleOperations([{ operations: [greet, start], plugin: "fixture-plugin" }], { invoke: false })
    expect(await advertised()).toBeUndefined()
  })

  it.each([
    { grant: "fixture", operations: ["fixture.start"], readOnly: undefined },
    { grant: "fixture:read", operations: undefined, readOnly: ["fixture"] },
  ])("advertises the permitted actions for $grant access", async ({ grant, operations, readOnly }) => {
    installConsoleSections("/work/app", ["fixture"])
    installConsoleOperations([{ operations: [greet, start], plugin: "fixture-plugin" }], { invoke: true })
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: [grant] }) })

    const response = await call("sections.list")
    expect(response.status).toBe(200)
    const { value } = await operationRpcResponseResult(response) as { value: { operations?: string[], readOnly?: string[] } }
    expect(value.operations).toEqual(operations)
    expect(value.readOnly).toEqual(readOnly)
  })

  it("marks the event, workflow, queue, task, and schedule operations that start app code", async () => {
    const { workflowOperations } = await import("../../workflow/dist/operations.js")
    const { queueOperations } = await import("../../queue/src/operations.ts")
    const { scheduleOperations } = await import("../../schedule/dist/operations.js")
    const { taskOperations } = await import("../src/task/operations.ts")
    const { eventDeliveryOperations } = await import("../src/database/console/operations.ts")
    const invoking = [...workflowOperations, ...queueOperations, ...scheduleOperations, ...taskOperations, ...eventDeliveryOperations].filter(operation => operation.invoke).map(operation => operation.name).sort()
    expect(invoking).toEqual(["events.replay", "events.retry", "queue.jobs-retry", "queue.outbox-retry", "queue.outbox-sweep", "queue.send", "schedule.run", "schedule.start", "task.run", "workflow.restart", "workflow.resume", "workflow.send-event", "workflow.start", "workflow.start-batch"])
  })
})

describe("contributed operations over the Console RPC", () => {
  it("enforces deployed confirmation and keeps CLI behavior through the signed Console forwarder", async () => {
    let dryRun = true
    const run = vi.fn((input: { dryRun: boolean }, { app, caller }: Parameters<typeof greet.run>[1]) => ({
      caller, dryRun: input.dryRun, user: app.user?.id,
    }))
    const operation = defineOperation({
      description: "Normalize a fixture.", input: v.object({ dryRun: v.optional(v.boolean(), () => dryRun) }),
      kind: "destructive", mcp: { catalog: true }, name: "fixture.normalized", readOnlyWhen: input => input.dryRun, report: () => "Normalized the fixture.", run, section: "fixture",
    })
    installConsoleOperations([{ operations: [operation] }])
    expect(await operation.input["~standard"].validate({})).toMatchObject({ value: { dryRun: true } })
    dryRun = false
    const signer = await signedConsoleAccess()
    const authorize = vi.fn(() => true)
    installConsoleAccess({ authorize, mode: "token" })
    try {
      const caller = { key: { id: "login-key" }, roles: ["member"], teamId: "team", user: { id: "ada" } }
      const proxy = (confirmed: boolean) => callOperation({
        authorization: "Bearer login-key", confirmed, env: {}, url: "http://localhost:3001/p/app",
        fetch: async (input, init) => {
          const request = new Request(input, init)
          return forwardProjectRequest(request, { caller: consoleForwardCaller(request, caller, "app"), key: signer.key, url: "http://vitehub.local" }, `/_vitehub/rpc/${operation.name}`, async (url, upstreamInit) => {
            const upstream = new Request(url, upstreamInit)
            expect(upstream.headers.has("authorization")).toBe(false)
            return handleConsoleRpcRequest(upstream, { remoteAddress: "127.0.0.1" })
          })
        },
      }, operation.name, {})
      expect(operationResultOf(await proxy(false))).toMatchObject({ ok: false, status: 409, code: "INTERNAL_R0026" })
      expect(run).not.toHaveBeenCalled()
      expect(operationResultOf(await proxy(true))).toEqual({ ok: true, value: { caller: "http", dryRun: false, user: "ada" } })
      expect(run).toHaveBeenCalledOnce()
      expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ via: "console", surface: "cli", user: { id: "ada" }, team: { id: "team", role: "member" } }))
    }
    finally {
      signer.restore()
    }
  })

  it("rejects an unconfirmed CLI call when server normalization makes it destructive", async () => {
    let dryRun = true
    const run = vi.fn(input => input)
    const operation = defineOperation({
      description: "Normalize a fixture.", input: v.object({ dryRun: v.optional(v.boolean(), () => dryRun) }),
      kind: "destructive", mcp: { catalog: true }, name: "fixture.normalized", readOnlyWhen: input => input.dryRun, report: () => "Normalized the fixture.", run, section: "fixture",
    })
    installConsoleOperations([{ operations: [operation] }])
    expect(await operation.input["~standard"].validate({})).toMatchObject({ value: { dryRun: true } })
    dryRun = false
    const denied = await call(operation.name, {}, { "x-vitehub-surface": "cli", "x-vitehub-confirmation": "required" })
    await expect(operationRpcResponseResult(denied)).resolves.toMatchObject({ ok: false, status: 409, code: "INTERNAL_R0026", fix: expect.stringContaining("--yes") })
    expect(run).not.toHaveBeenCalled()
    const confirmed = await call(operation.name, {}, { "x-vitehub-surface": "cli", "x-vitehub-confirmation": "confirmed" })
    await expect(operationRpcResponseResult(confirmed)).resolves.toMatchObject({ ok: true, value: { dryRun: false } })
    expect(run).toHaveBeenCalledOnce()
    expect((await call(operation.name)).status).toBe(200)
    expect((await call(operation.name, {}, { "x-vitehub-surface": "cli" })).status).toBe(200)
    expect((await call(operation.name, { dryRun: true }, { "x-vitehub-surface": "cli", "x-vitehub-confirmation": "required" })).status).toBe(200)
  })

  it("refuses another project's mutation before invoking its handler", async () => {
    const mutate = vi.fn(() => "changed")
    installConsoleProjectRoot("/work/other")
    installConsoleOperations([{ operations: [defineOperation({ description: "Mutate a fixture.", input: v.strictObject({}), kind: "write", mcp: { catalog: true }, name: "fixture.fail", report: () => "Changed the fixture.", section: "fixture", run: mutate })] }])
    const result = await callOperation({
      url: "http://localhost:5173", env: {}, roots: ["/work/expected"],
      fetch: async (input, init) => handleConsoleRpcRequest(new Request(input, init)),
    }, "fixture.fail", {})
    expect(operationResultOf(result)).toMatchObject({ ok: false, code: "INTERNAL_R0025", status: 409 })
    expect(mutate).not.toHaveBeenCalled()
    expect(await callOperation({ url: "http://localhost:5173", env: {}, roots: ["/work/other"], fetch: async (input, init) => handleConsoleRpcRequest(new Request(input, init)) }, "fixture.fail", {})).toMatchObject({ ok: true, output: "changed" })
    expect(mutate).toHaveBeenCalledOnce()
  })

  it("allows agent access through the built-in adapters without accepting forged Console grants", async () => {
    installConsoleAccess({ mode: "open", authorize: ({ user }) => user?.id === "editor" ? { sections: ["agents:read"] } : false })
    const registry = await installViteHubConsoleOperations()
    const app = { access: { mode: "agent", sections: "all" as const }, user: { id: "editor" } }
    const run = async (name: string, input: unknown, context: Parameters<OperationRegistry["call"]>[2]) => operationResultOf(await registry.call(name, input, context))
    expect(await run("sections.list", {}, { app, caller: "agent" })).toMatchObject({ ok: true, value: { scoped: true } })
    expect(await run("invocations.delete", { id: "unreachable" }, { app, caller: "agent" })).toMatchObject({ ok: false, status: 403 })
    expect(await run("sections.list", {}, { app: { ...app, user: null }, caller: "agent" })).toMatchObject({ ok: false, status: 403 })
    expect(await run("sections.list", {}, { app: { ...app, access: { mode: "open", sections: "all" } }, caller: "ui" })).toMatchObject({ ok: false, status: 403 })
  })

  it("runs an operation that a plugin contributed", async () => {
    installConsoleOperations([{ operations: [greet, secret], plugin: "fixture-plugin" }])
    const response = await call("fixture.greet", { name: "Ada" })
    expect(response.status).toBe(200)
    await expect(operationRpcResponseResult(response)).resolves.toEqual({ ok: true, value: { caller: "ui", greeting: "Hello Ada", user: null } })
    expect(consoleOperationRegistry().operations.map(operation => operation.name)).toContain("fixture.greet")
  })

  it("uses generated development identity when runtime NODE_ENV changes", async () => {
    installConsoleDevelopment("/work/app", true)
    vi.stubEnv("NODE_ENV", "production")
    installConsoleOperations([{ operations: [greet] }])
    expect((await call("fixture.greet", { name: "Ada" }, {}, "http://192.168.1.20:5173/_vitehub/rpc")).status).toBe(403)
    installConsoleDevelopment("/work/app", false)
    vi.stubEnv("NODE_ENV", "development")
    expect((await call("fixture.greet", { name: "Ada" }, {}, "https://app.example.com/_vitehub/rpc")).status).toBe(200)
  })

  it("gives an operation the project root only on a development server", async () => {
    const root = defineOperation({ description: "Read the project root.", input: v.object({}), kind: "read", mcp: { catalog: true }, name: "fixture.root", section: false, user: false, run: (_input, { app }) => ({ projectRoot: app.projectRoot ?? null }) })
    installConsoleOperations([{ operations: [root] }])
    installConsoleDevelopment("/work/app", true)
    await expect(operationRpcResponseResult(await call("fixture.root", {}, {}, "http://localhost:5173/_vitehub/rpc"))).resolves.toEqual({ ok: true, value: { projectRoot: "/work/app" } })
    installConsoleDevelopment("/work/app", false)
    await expect(operationRpcResponseResult(await call("fixture.root"))).resolves.toEqual({ ok: true, value: { projectRoot: null } })
  })

  it("runs a CLI call over HTTP as the http caller", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    const response = await call("fixture.greet", { name: "Ada" }, { "x-vitehub-surface": "cli" })
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: true, value: { caller: "http" } })
  })

  it("checks the input against the schema and names the fields", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    const response = await call("fixture.greet", { name: 1, extra: true })
    expect(response.status).toBe(400)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_INVALID_INPUT", message: expect.stringContaining("fixture.greet rejected its input"), ok: false, status: 400 })
  })

  it("denies the operation without access to its section", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    const denied = await call("fixture.greet", { name: "Ada" })
    expect(denied.status).toBe(403)
    await expect(operationRpcResponseResult(denied)).resolves.toMatchObject({ ok: false, status: 403 })
    installConsoleAccess({ authorize: () => ({ sections: ["fixture"] }), mode: "open" })
    expect((await call("fixture.greet", { name: "Ada" })).status).toBe(200)
  })

  it("reports the code, message, and fix of a failure", async () => {
    installConsoleOperations([{ operations: [secret], plugin: "fixture-plugin" }])
    const response = await call("fixture.fail")
    expect(response.status).toBe(409)
    await expect(operationRpcResponseResult(response)).resolves.toEqual({ code: "FIXTURE_R0001", fix: "Create one first.", message: "Nothing to do.", ok: false, status: 409 })
  })

  it("answers 404 for an operation that no plugin contributed", async () => {
    const response = await call("fixture.missing")
    expect(response.status).toBe(404)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", fix: "Use a Console or `vitehub` CLI of the same ViteHub version as the app." })
  })

  it("reports an unknown operation in an enabled feature", async () => {
    installConsoleOperations([{ operations: [defineOperation({ ...greet, name: "agents.list" })], plugin: "fixture-plugin" }])
    const response = await call("agents.missing")
    expect(response.status).toBe(404)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", message: "This app has no operation named `agents.missing`." })
  })

  it.each([["kv", "`kv`"], ["blob", "`blob`"], ["content", "`server/content.ts`"]])("reports a disabled %s plugin operation", async (feature, fix) => {
    const response = await call(`${feature}.list`)
    expect(response.status).toBe(404)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ code: "WHOCALLS_UNKNOWN_OPERATION", fix: expect.stringContaining(fix) })
  })

  it("names the feature to turn on for an operation of a feature that the app does not have", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    const response = await call("agents.list")
    expect(response.status).toBe(404)
    await expect(operationRpcResponseResult(response)).resolves.toMatchObject({
      code: "WHOCALLS_UNKNOWN_OPERATION",
      fix: "Add an Agent Definition, such as `server/agents/support.ts`, and set `agent` in `vitehub()`, or in the `vitehub` key of `nuxt.config.ts`. Then restart the dev server, or build and deploy the app again.",
      message: "This app does not serve `agents.list`, because its feature is off.",
    })
  })

  it("fails the build when a plugin reuses the name of another operation", async () => {
    const same = defineOperation({ ...greet, run: ({ name }) => ({ caller: "ui" as const, greeting: name, user: null }) })
    const contribution = (plugin: string, operation: unknown) => ({ export: "ops", load: async () => operation, module: "fixture", plugin })
    await expect(assertUniqueOperationNames([contribution("first", greet), contribution("second", same)]))
      .rejects.toMatchObject({ code: "INTERNAL_B0048", message: expect.stringContaining("first and second") })
    const builtin = defineOperation({ ...greet, name: "agents.list" })
    await expect(assertUniqueOperationNames([contribution("shadow", builtin)])).rejects.toMatchObject({ code: "INTERNAL_B0048" })
  })

  it("registers the built-in Console operations without collisions", async () => {
    const operations = await loadConsoleOperations()
    expect(createOperationRegistry([{ operations, plugin: "vite-hub" }]).get("agents.list")).toBeDefined()
  })

  it("installs the registry for agent tools, which need no prior RPC call", async () => {
    const registry = await installViteHubConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    expect(await installedOperationRegistry()).toBe(registry)
    expect(registry.get("fixture.greet")).toBeDefined()
    expect(registry.get("agents.list")).toBeDefined()
  })

  it("loads the Console runtime once, on the first accepted request or agent tool", async () => {
    const load = vi.fn(async () => () => { installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }]) })
    try {
      const restore = await signedCalls()
      signAs = undefined
      installConsoleRuntime(load)
      expect((await call("fixture.greet", { name: "Ada" })).status).toBe(401)
      expect(load).not.toHaveBeenCalled()
      restore()

      installConsoleAccess({ mode: "open" })
      const [first, second] = await Promise.all([call("fixture.greet", { name: "Ada" }), call("fixture.greet", { name: "Grace" })])
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect((await installedOperationRegistry())?.get("fixture.greet")).toBeDefined()
      expect(load).toHaveBeenCalledOnce()
    }
    finally {
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.runtime"))
      installOperationRegistryLoader(undefined)
    }
  })

  it("retries a Console runtime that failed to load", async () => {
    const load = vi.fn<() => Promise<() => void>>()
      .mockRejectedValueOnce(new Error("rebuilding"))
      .mockImplementation(async () => () => { installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }]) })
    try {
      installConsoleRuntime(load)
      await expect(installedOperationRegistry()).rejects.toThrow("rebuilding")
      expect((await installedOperationRegistry())?.get("fixture.greet")).toBeDefined()
      expect(load).toHaveBeenCalledTimes(2)
    }
    finally {
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.runtime"))
      installOperationRegistryLoader(undefined)
    }
  })

  it("builds the registry once when nothing is installed", () => {
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.operations"))
    expect(installedRegistry()).toBe(installedRegistry())
  })

  it("serves a development server without sign-in only to this machine", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    installConsoleDevelopment("/work/app", true)
    for (const mode of ["local", "open"] as const) {
      installConsoleAccess({ mode })
      expect((await call("fixture.greet", { name: "Ada" }, {}, "http://localhost:5173/_vitehub/rpc")).status).toBe(200)
      expect((await call("fixture.greet", { name: "Ada" }, {}, "http://127.0.0.1:5173/_vitehub/rpc")).status).toBe(200)
      expect((await call("fixture.greet", { name: "Ada" }, {}, "http://[::1]:5173/_vitehub/rpc")).status).toBe(200)
      const lan = await call("fixture.greet", { name: "Ada" }, {}, "http://192.168.1.20:5173/_vitehub/rpc")
      expect(lan.status).toBe(403)
      await expect(operationRpcResponseResult(lan)).resolves.toMatchObject({ code: "CONSOLE_LOOPBACK_ONLY", fix: expect.stringContaining("console.auth"), ok: false })
      const tunnel = await call("fixture.greet", { name: "Ada" }, { "x-forwarded-host": "abc.trycloudflare.com" }, "http://localhost:5173/_vitehub/rpc")
      expect(tunnel.status).toBe(403)
      const rebound = await call("fixture.greet", { name: "Ada" }, { host: "attacker.example" }, "http://localhost:5173/_vitehub/rpc")
      expect(rebound.status).toBe(403)
      const unknown = await call("fixture.greet", { name: "Ada" }, { "x-forwarded-for": "127.0.0.1" }, "http://localhost:5173/_vitehub/rpc", null)
      expect(unknown.status).toBe(403)
    }
  })

  it("checks the peer address when the host exposes it, and leaves production alone", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    const handle = (remoteAddress: string) => handleConsoleRpcRequest(new Request("http://localhost:5173/_vitehub/rpc/fixture.greet", {
      body: JSON.stringify({ name: "Ada" }),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    }), { remoteAddress })
    installConsoleDevelopment("/work/app", true)
    expect((await handle("::1")).status).toBe(200)
    expect((await handle("::ffff:127.0.0.1")).status).toBe(200)
    expect((await handle("203.0.113.9")).status).toBe(403)
    vi.stubEnv("NODE_ENV", "development")
    installConsoleDevelopment("/work/app", false)
    expect((await call("fixture.greet", { name: "Ada" }, {}, "https://app.example.com/_vitehub/rpc")).status).toBe(200)
  })

  it("does not apply the loopback rule to signed calls", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    installConsoleDevelopment("/work/app", true)
    const restore = await signedCalls()
    try {
      expect((await call("fixture.greet", { name: "Ada" }, {}, "http://192.168.1.20:5173/_vitehub/rpc", "192.168.1.30")).status).toBe(200)
    }
    finally {
      restore()
    }
  })

  it("gives a development server without sign-in the local developer as the user, and production none", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    const user = async (url: string) => (await operationRpcResponseResult(await call("fixture.greet", { name: "Ada" }, {}, url)) as { value: { user: string | null } }).value.user
    installConsoleDevelopment("/work/app", true)
    for (const mode of ["local", "open"] as const) {
      installConsoleAccess({ mode })
      expect(await user("http://localhost:5173/_vitehub/rpc"), mode).toBe("local")
    }
    let restore = await signedCalls({ id: "ada" })
    expect(await user("http://localhost:5173/_vitehub/rpc")).toBe("ada")
    restore()
    restore = await signedCalls()
    expect(await user("http://localhost:5173/_vitehub/rpc")).toBeNull()
    restore()
    installConsoleDevelopment("/work/app", false)
    vi.stubEnv("NODE_ENV", "development")
    installConsoleAccess({ mode: "local" })
    expect((await call("fixture.greet", { name: "Ada" })).status).toBe(403)
    installConsoleAccess({ mode: "open" })
    expect(await user("https://app.example.com/_vitehub/rpc")).toBeNull()
  })

  it("names the project of the local dev RPC in a response header", async () => {
    installConsoleOperations([{ operations: [greet], plugin: "fixture-plugin" }])
    installConsoleProjectRoot("/work/app")
    installConsoleAccess({ mode: "local" })
    installConsoleDevelopment("/work/app", true)
    const local = await call("fixture.greet", { name: "Ada" }, {}, "http://localhost:5173/_vitehub/rpc")
    expect(local.headers.get(operationRootHeader)).toBe(projectRootHash("/work/app"))
    installConsoleAccess({ mode: "open" })
    expect((await call("fixture.greet", { name: "Ada" })).headers.has(operationRootHeader)).toBe(false)
  })

  it("gives the section resolver the sections that console.authorize allows for a user", async () => {
    const { installedOperationSectionResolver } = await import("@vite-hub/internal/operations")
    const authorize = vi.fn(({ user }: { user?: { id: string } }) => user?.id === "editor" ? { sections: ["content"] } : false)
    installConsoleAccess({ authorize: authorize as never, mode: "open" })
    const resolve = installedOperationSectionResolver()!
    expect(await resolve({ user: { id: "editor" } })).toEqual(["content"])
    expect(await resolve({ user: { id: "viewer" } })).toEqual([])
    expect(await resolve({ user: null })).toEqual([])
    installConsoleAccess({ mode: "open" })
    expect(await installedOperationSectionResolver()!({ user: null })).toBe("all")
  })
})
