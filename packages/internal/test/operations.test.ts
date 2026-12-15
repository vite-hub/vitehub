import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"

import { createConsoleKeyPair } from "../src/console-signature.ts"
import { callOperation, collectOperationContributions, createOperationRegistry, defineOperation, isPromptFreeMcpWrite, operationCliPath, operationInputJsonSchema, operationListed, operationSection, operationsOf, operationToolName, projectRootHash, promptFreeMcpWriteList, runOperation, table } from "../src/operations.ts"

import type { OperationContext } from "../src/operations.ts"
import { operationRpcResponse } from "../test-utils/operation-rpc.ts"

const greet = defineOperation({
  description: "Greet someone.",
  input: v.object({ name: v.string(), times: v.optional(v.number()) }),
  kind: "read",
  name: "demo.greet",
  run: input => `hello ${input.name}`,
  section: "demo",
})

function context(sections: "all" | string[]): OperationContext {
  return { access: { mode: "open", sections }, surface: "console", user: null }
}

const fromPath = { description: "Greet someone.", input: v.object({}), kind: "read", run: () => "hello" } as const

describe("operations named by their file path", () => {
  it("takes the section from the name when `section` is missing", () => {
    expect(defineOperation({ ...fromPath, name: "demo.greet" })).toMatchObject({ name: "demo.greet", section: "demo" })
    expect(defineOperation({ ...fromPath, name: "demo.greet", section: false })).toMatchObject({ section: false })
  })

  it("names an operation in `<section>/<verb>` from its path", () => {
    const [operation] = operationsOf(defineOperation(fromPath), "reports/list-all")
    expect(operation).toMatchObject({ name: "reports.list-all", section: "reports" })
    expect(operationCliPath(operation!)).toEqual({ command: "list-all", namespace: "reports" })
  })

  it("lets an explicit name or section win over the path", () => {
    expect(operationsOf(defineOperation({ ...fromPath, section: false }), "reports/list")[0]).toMatchObject({ name: "reports.list", section: false })
    expect(operationsOf(defineOperation({ ...fromPath, name: "digest.send" }), "reports/list")[0]).toMatchObject({ name: "digest.send", section: "digest" })
    expect(operationsOf(defineOperation({ ...fromPath, name: "digest.send" }), "digest")[0]).toMatchObject({ name: "digest.send" })
  })

  it("asks for a name when the path cannot give one", () => {
    expect(() => operationsOf(defineOperation(fromPath), "ping")).toThrow("put the file in `server/operations/<section>/<verb>.ts`")
    expect(() => operationsOf(defineOperation(fromPath))).toThrow("put the file in `server/operations/<section>/<verb>.ts`")
    expect(() => operationsOf([defineOperation(fromPath)], "reports/list")).toThrow("an operation in a list needs a `name`")
    expect(() => operationsOf(defineOperation(fromPath), "reports/listAll")).toThrow("the folder and the file must be lower case words")
  })

  it("skips section helpers but rejects invalid flat exports and mixed lists", () => {
    expect(operationsOf(undefined, "reports/lib")).toEqual([])
    expect(operationsOf({ name: "helper" }, "reports/lib")).toEqual([])
    expect(operationsOf(["helper"], "reports/lib")).toEqual([])
    expect(() => operationsOf(undefined, "reports")).toThrow("a contributed export must hold defineOperation() results")
    expect(() => operationsOf([defineOperation({ ...fromPath, name: "reports.list" }), false], "reports/lib")).toThrow("a contributed export must hold defineOperation() results")
  })

  it("keeps the path of an app operation file when it collects contributions", async () => {
    const plugin = { name: "app", vitehub: { operations: [{ module: "/app/server/operations/reports/list.ts", path: "reports/list" }, { module: "/app/server/operations/ping.ts" }] } }
    expect(await collectOperationContributions([plugin])).toEqual([
      { export: "default", module: "/app/server/operations/reports/list.ts", path: "reports/list", plugin: "app" },
      { export: "default", module: "/app/server/operations/ping.ts", plugin: "app" },
    ])
  })
})

describe("operations", () => {
  it("runs an operation by name with a checked input", async () => {
    const registry = createOperationRegistry([{ operations: [greet] }])
    expect(await runOperation(registry, "demo.greet", { name: "Ada" }, context("all"))).toEqual({ ok: true, value: "hello Ada" })
  })

  it("reports invalid input with a code and a fix", async () => {
    const registry = createOperationRegistry([{ operations: [greet] }])
    const result = await runOperation(registry, "demo.greet", { name: 1 }, context("all"))
    expect(result).toMatchObject({ code: "INTERNAL_R0022", ok: false, status: 400 })
    expect(result.ok === false && result.fix).toContain("--help")
  })

  it("denies a call outside the section of the access", async () => {
    const registry = createOperationRegistry([{ operations: [greet] }])
    expect(await runOperation(registry, "demo.greet", { name: "Ada" }, context(["other"]))).toMatchObject({ code: "INTERNAL_R0023", ok: false, status: 403 })
  })

  it("lets a read-only grant run reads and dry runs, and refuses writes", async () => {
    const write = defineOperation({ description: "Write.", input: v.object({ dryRun: v.optional(v.boolean()) }), kind: "write", name: "demo.write", readOnlyWhen: input => input.dryRun === true, run: () => "done", section: "demo" })
    const registry = createOperationRegistry([{ operations: [greet, write] }])
    const readOnly = context(["demo:read"])
    expect(await runOperation(registry, "demo.greet", { name: "Ada" }, readOnly)).toEqual({ ok: true, value: "hello Ada" })
    expect(await runOperation(registry, "demo.write", { dryRun: true }, readOnly)).toEqual({ ok: true, value: "done" })
    const refused = await runOperation(registry, "demo.write", {}, readOnly)
    expect(refused).toMatchObject({ code: "INTERNAL_R0023", ok: false, status: 403 })
    expect(refused.ok === false && refused.message).toContain("read-only")
    expect(await runOperation(registry, "demo.write", {}, context(["demo:read", "demo"]))).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.greet", { name: "Ada" }, context(["other:read"]))).toMatchObject({ code: "INTERNAL_R0023", ok: false })
  })

  it("reads the section from the input when the section is a function", async () => {
    const dynamic = defineOperation({
      description: "Read a section.",
      input: v.object({ section: v.string() }),
      kind: "read",
      name: "demo.dynamic",
      run: input => input.section,
      section: input => input.section,
    })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    expect(await runOperation(registry, "demo.dynamic", { section: "a" }, context(["a"]))).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.dynamic", { section: "b" }, context(["a"]))).toMatchObject({ ok: false, status: 403 })
  })

  it.each(["demo:media", "demo:read", "demo:media:read"])("reserves %s for grants instead of static section ids", (section) => {
    expect(() => defineOperation({ ...greet, section })).toThrow("section ids cannot contain ':'")
    expect(() => defineOperation({ ...greet, scope: () => "store", section })).toThrow("section ids cannot contain ':'")
  })

  it.each(["read", "write"] as const)("refuses colon-bearing dynamic sections for %s calls", async (kind) => {
    const run = vi.fn(() => "done")
    const dynamic = defineOperation({ ...greet, input: v.object({ section: v.string() }), kind, run, section: input => input.section })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    for (const section of ["demo:media", "demo:read", "demo:media:read"]) {
      for (const access of [context(["demo"]), context([section]), context([`${section}:read`]), context("all")]) {
        expect(await runOperation(registry, "demo.greet", { section }, access)).toMatchObject({ ok: false, status: 403 })
      }
      expect(operationSection(dynamic, { section })).toBeUndefined()
    }
    expect(run).not.toHaveBeenCalled()
    expect(await runOperation(registry, "demo.greet", { section: "demo" }, context(["demo"]))).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.greet", { section: "demo" }, context(["demo:read"]))).toMatchObject({ ok: kind === "read" })
  })

  it("applies the scope only after validating the section from the input", async () => {
    const dynamic = defineOperation({ ...greet, input: v.object({ section: v.string() }), kind: "write", section: input => input.section, scope: () => "edit", run: () => "done" })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    const edit = context(["demo:edit"])
    expect(await runOperation(registry, "demo.greet", { section: "demo" }, edit)).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.greet", { section: "other" }, edit)).toMatchObject({ ok: false, status: 403 })
    expect(operationSection(dynamic, { section: "demo:edit" })).toBeUndefined()
  })

  it("limits a scoped grant to its scope, and lets the section grant every scope", async () => {
    const scoped = { description: "Use a store.", input: v.object({ store: v.optional(v.string()) }), name: "demo.store", run: () => "done", scope: (input: { store?: string }) => input.store ?? "default", section: "demo" } as const
    const read = defineOperation({ ...scoped, kind: "read" })
    const write = defineOperation({ ...scoped, kind: "write", name: "demo.save" })
    const registry = createOperationRegistry([{ operations: [read, write] }])
    expect(operationSection(read, { store: "media" })).toBe("demo:media")
    expect(operationSection(read, { store: "read" })).toBe("demo")
    expect(operationSection(read, { store: "a:b" })).toBe("demo")

    const media = context(["demo:media"])
    expect(await runOperation(registry, "demo.save", { store: "media" }, media)).toEqual({ ok: true, value: "done" })
    const refused = await runOperation(registry, "demo.save", {}, media)
    expect(refused).toMatchObject({ code: "INTERNAL_R0023", ok: false, status: 403 })
    expect(refused.ok === false && refused.message).toContain('"demo:default"')
    expect(refused.ok === false && refused.message).toContain('"demo" (every scope)')
    expect(await runOperation(registry, "demo.save", { store: "read" }, media)).toMatchObject({ ok: false, status: 403 })

    const mediaRead = context(["demo:media:read"])
    expect(await runOperation(registry, "demo.store", { store: "media" }, mediaRead)).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.save", { store: "media" }, mediaRead)).toMatchObject({ ok: false, status: 403 })

    for (const sections of [["demo"], "all"] as const) {
      expect(await runOperation(registry, "demo.save", { store: "private" }, context(sections === "all" ? sections : [...sections]))).toMatchObject({ ok: true })
    }
    expect(await runOperation(registry, "demo.store", { store: "private" }, context(["demo:read"]))).toMatchObject({ ok: true })
    expect(await runOperation(registry, "demo.save", { store: "private" }, context(["demo:read"]))).toMatchObject({ ok: false, status: 403 })

    expect(operationListed(media.access, write, write)).toBe(true)
    expect(operationListed(mediaRead.access, write, write)).toBe(false)
    expect(operationListed(mediaRead.access, read, read)).toBe(true)
    expect(operationListed(context(["other:media"]).access, read, read)).toBe(false)
    expect(operationListed(media.access, greet, greet)).toBe(false)
  })

  it("rejects a scope without a section id", () => {
    expect(() => defineOperation({ description: "Scope.", input: v.object({}), kind: "read", name: "demo.scope", run: () => null, scope: () => "a", section: false })).toThrow("scope must be a function")
  })

  it("denies an unresolved dynamic section even with access to all sections", async () => {
    const run = vi.fn(() => "done")
    const dynamic = defineOperation({
      description: "Read a known section.",
      input: v.object({ section: v.string() }),
      kind: "read",
      name: "demo.dynamic",
      run,
      section: input => input.section === "demo" ? "demo" : undefined,
    })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    for (const sections of ["all", ["demo"], ["demo:read"]] as const) {
      expect(await runOperation(registry, "demo.dynamic", { section: "unknown" }, context(sections === "all" ? sections : [...sections]))).toMatchObject({ code: "INTERNAL_R0023", ok: false, status: 403 })
    }
    expect(run).not.toHaveBeenCalled()
    expect(await runOperation(registry, "demo.dynamic", { section: "demo" }, context("all"))).toEqual({ ok: true, value: "done" })
  })

  it("returns a coded failure for an invalid operation target without dispatch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(await callOperation({ env: {}, fetch, url: "not a URL" }, "demo.greet", { name: "Ada" })).toMatchObject({ code: "INTERNAL_R0024", ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([true, false])("signs only without a discovered project root, and sends no bearer token or cookie (discovered: %s)", async discovered => {
    const { privateKey } = await createConsoleKeyPair()
    const env = {
      VITEHUB_CONSOLE_AUTHORIZATION: "Bearer token",
      VITEHUB_CONSOLE_COOKIE: "session=token",
      VITEHUB_CONSOLE_PRIVATE_KEY_CI: privateKey,
    }
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => operationRpcResponse(init?.body, { ok: true, value: "done" }))
    expect(await callOperation({ env, fetch, url: "http://localhost:5173", ...(discovered ? { roots: ["/app"] } : {}) }, "demo.greet", { name: "Ada" })).toMatchObject({ ok: true })
    const headers = new Headers(fetch.mock.calls[0]![1]?.headers)
    expect(headers.has("x-vitehub-signature")).toBe(!discovered)
    for (const header of ["authorization", "cookie"]) expect(headers.has(header), header).toBe(false)
  })

  it.each([true, false])("says to pass --url when a dev server that the command found asks for sign-in (found: %s)", async found => {
    const fix = "For the CLI, set `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`."
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ code: "CONSOLE_SIGNATURE_MISSING", fix, message: "This request is not signed.", ok: false, status: 401 }, { status: 401 }))
    const result = await callOperation({ env: {}, fetch, url: "http://localhost:5173", ...(found ? { roots: ["/app"] } : {}) }, "demo.greet", { name: "Ada" })
    expect(result).toMatchObject({
      code: "CONSOLE_SIGNATURE_MISSING",
      fix: found ? `Pass --url http://localhost:5173 to send credentials. A command sends none to the dev server that it finds. ${fix}` : fix,
      ok: false,
      status: 401,
    })
  })

  it("returns a coded failure when the operation response body is interrupted", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":true,"value":'))
        controller.error(new Error("Connection reset"))
      },
    })))
    expect(await callOperation({ env: {}, fetch, url: "https://example.com" }, "demo.greet", { name: "Ada" })).toMatchObject({ code: "INTERNAL_R0024", message: expect.stringContaining("Connection reset"), ok: false })
  })

  it("keeps the diagnostic fields of a thrown error", async () => {
    const failing = defineOperation({
      description: "Fail.",
      input: v.object({}),
      kind: "write",
      name: "demo.fail",
      run: () => {
        throw Object.assign(new Error("Nothing to publish."), { code: "DEMO_R0001", details: { id: 1 }, fix: "Save a draft first.", status: 409 })
      },
      section: false,
    })
    const registry = createOperationRegistry([{ operations: [failing] }])
    expect(await runOperation(registry, "demo.fail", {}, context([]))).toEqual({
      code: "DEMO_R0001", details: { id: 1 }, fix: "Save a draft first.", message: "Nothing to publish.", ok: false, status: 409,
    })
  })

  it("fails the build when two operations share a name", () => {
    const other = defineOperation({ ...greet, run: () => "other" })
    expect(() => createOperationRegistry([{ operations: [greet], plugin: "a" }, { operations: [other], plugin: "b" }])).toThrowError(/Two operations are named "demo.greet" \(a and b\)/)
  })

  it("rejects a definition with a bad name", () => {
    expect(() => defineOperation({ ...greet, name: "Greet" })).toThrowError(/section\.verb/)
  })

  it("builds a JSON Schema for the input of a valibot schema", () => {
    expect(operationInputJsonSchema(greet)).toMatchObject({ properties: { name: { type: "string" }, times: { type: "number" } }, required: ["name"], type: "object" })
  })

  it("collects contributions from plugins once, also from a function", async () => {
    const entry = { export: "ops", module: "@demo/operations" }
    expect(await collectOperationContributions([{ name: "a", vitehub: { operations: [entry] } }, { name: "b", vitehub: { operations: async () => [entry] } }, { name: "c" }, { name: "d", vitehub: { operations: () => [] } }])).toEqual([{ export: "ops", module: "@demo/operations", plugin: "a" }])
  })

  it("fails when two operations are the same CLI command", () => {
    const first = defineOperation({ ...greet, name: "agents.list", section: "agents" })
    const second = defineOperation({ ...greet, name: "invocations.list", section: "agents" })
    expect(() => createOperationRegistry([{ operations: [first, second], plugin: "vite-hub" }])).toThrowError(/both the CLI command `vitehub agents list`/)
    const moved = defineOperation({ ...second, cli: { namespace: "invocations" } })
    expect(operationCliPath(moved)).toEqual({ command: "list", namespace: "invocations" })
    expect(() => createOperationRegistry([{ operations: [first, moved] }])).not.toThrow()
    try {
      createOperationRegistry([{ operations: [first, second] }])
    }
    catch (error) {
      expect(error).toMatchObject({ code: "INTERNAL_B0049" })
    }
  })

  it("names MCP tools without dots, and fails when two operations share a tool name", () => {
    expect(operationToolName("content.publish")).toBe("content_publish")
    expect(operationToolName("a-b.c d/é")).toBe("a-b_c_d__")
    const dotted = defineOperation({ ...greet, name: "content.publish", section: "content" })
    const underscored = { ...greet, name: "content_publish", section: "content" }
    try {
      createOperationRegistry([{ operations: [dotted, underscored] }])
      expect.unreachable()
    }
    catch (error) {
      expect(error).toMatchObject({ code: "INTERNAL_B0050" })
      expect(String(error)).toContain("content_publish")
    }
    expect(() => createOperationRegistry([{ operations: [dotted, { ...underscored, mcp: false as const }] }])).not.toThrow()
  })

  it("rejects a request limit below the default and a key that clashes with a CLI flag", () => {
    expect(() => defineOperation({ ...greet, maxRequestBytes: 1024 })).toThrowError(/can only raise the limit above 65536 bytes/)
    expect(defineOperation({ ...greet, maxRequestBytes: 128 * 1024 }).maxRequestBytes).toBe(128 * 1024)
    for (const key of ["timeout", "json", "yes", "input"]) {
      expect(() => defineOperation({ ...greet, input: v.object({ [key]: v.string() }) as never }), key).toThrowError(new RegExp(`input key "${key}" is a CLI flag`))
    }
    expect(defineOperation({ ...greet, input: v.object({ url: v.string() }) as never }).name).toBe(greet.name)
    try {
      defineOperation({ ...greet, input: v.object({ timeout: v.string() }) as never })
    }
    catch (error) {
      expect(error).toMatchObject({ code: "INTERNAL_R0020" })
    }
  })

  it("allows a key that names a CLI flag when it is positional or the operation has no CLI command", () => {
    for (const key of ["timeout", "json", "yes", "input"]) {
      const input = v.object({ [key]: v.string() }) as never
      expect(defineOperation({ ...greet, cli: { positional: [key] }, input }), key).toMatchObject({ cli: { positional: [key] } })
      expect(defineOperation({ ...greet, cli: false, input }), key).toMatchObject({ cli: false })
    }
    expect(() => defineOperation({ ...greet, cli: { positional: ["name"] }, input: v.object({ name: v.string(), json: v.string() }) as never })).toThrowError(/input key "json" is a CLI flag.*cli\.positional/)
  })

  it("hashes a project root the same with or without a trailing slash", () => {
    expect(projectRootHash("/home/app")).toBe(projectRootHash("/home/app/"))
    expect(projectRootHash("/home/app")).not.toBe(projectRootHash("/home/other"))
  })

  it("keeps readOnlyWhen for the CLI and agents", () => {
    const publish = defineOperation({ ...greet, kind: "destructive", name: "demo.publish", readOnlyWhen: () => true })
    expect(publish.readOnlyWhen?.({ name: "x" })).toBe(true)
    expect(() => defineOperation({ ...greet, readOnlyWhen: "yes" as never })).toThrowError(/readOnlyWhen must be a function/)
  })

  it("keeps the MCP title and text format of an operation, and checks them", () => {
    const titled = defineOperation({ ...greet, mcp: { format: () => "Hello.", title: "Greet someone" } })
    expect(titled.mcp).toMatchObject({ title: "Greet someone" })
    expect(defineOperation({ ...greet, mcp: false }).mcp).toBe(false)
    for (const mcp of [true, { title: "" }, { format: "text" }]) {
      expect(() => defineOperation({ ...greet, mcp: mcp as never })).toThrowError(/mcp must be false, or an object/)
    }
  })
})


it.each(["inspect", "provision", "seed"])("rejects %s as an operation namespace in the registry", namespace => {
  const operation = defineOperation({
    name: `${namespace}.custom`, description: "Reserved namespace.", kind: "read", section: namespace,
    input: v.object({}), run: () => true,
  })
  expect(() => createOperationRegistry([{ operations: [operation] }])).toThrowError(/reserved/)
})

it("rejects an operation that claims a setup command name", () => {
  for (const namespace of ["init", "add", "remove", "status", "catalog", "link", "unlink", "deploy", "deployments", "drain"]) {
    const operation = defineOperation({
      name: `${namespace}.custom`, description: "Setup command name.", kind: "read", section: namespace,
      input: v.object({}), run: () => true,
    })
    expect(() => createOperationRegistry([{ operations: [operation] }])).toThrowError(/reserved/)
  }
})

describe("table", () => {
  it("pads every column but the last", () => {
    expect(table([["NAME", "STATUS"], ["queue-a", "ok "], ["b", "failed"]])).toBe("NAME     STATUS\nqueue-a  ok \nb        failed")
  })
})

describe("prompt-free MCP writes", () => {
  it("lists comment replies, comment resolves, and draft saves only", () => {
    for (const name of ["comments.reply", "comments.resolve", "content.save"]) expect(isPromptFreeMcpWrite(name)).toBe(true)
    for (const name of ["content.publish", "content.remove", "content.restore", "content.schedule", "comments.reopen", "kv.set"]) expect(isPromptFreeMcpWrite(name)).toBe(false)
    expect(promptFreeMcpWriteList).toBe("comments.reply, comments.resolve or content.save")
  })
})
