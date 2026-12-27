import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"

import { createConsoleKeyPair } from "../src/console-signature.ts"
import { toOperationFailure } from "../src/operation-definition.ts"
import { OperationDefinitionError } from "whocalls"
import { callOperation, collectOperationContributions, createOperationRegistry, defineOperation, isPromptFreeMcpWrite, operationCliPath, operationInputJsonSchema, operationListed, operationSection, operationsOf, projectRootHash, promptFreeMcpWriteList, table } from "../src/operations.ts"

import type { OperationApp, OperationRegistry, Result } from "../src/operations.ts"

const greet = defineOperation({
  description: "Greet someone.",
  input: v.object({ name: v.string(), times: v.optional(v.number()) }),
  kind: "read",
  mcp: { catalog: true },
  name: "demo.greet",
  run: input => `hello ${input.name}`,
  section: "demo",
})

function app(sections: "all" | readonly string[]): OperationApp {
  return { access: { mode: "open", sections }, user: null }
}

async function call(registry: OperationRegistry, name: string, input: unknown, sections: "all" | readonly string[]): Promise<Result> {
  return await registry.call(name, input, { app: app(sections), caller: "http" })
}

const done = { mcp: { catalog: true }, report: () => "Done." } as const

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
    expect(await call(registry, "demo.greet", { name: "Ada" }, "all")).toMatchObject({ ok: true, output: "hello Ada" })
  })

  it("reports invalid input with a code and a fix", async () => {
    const registry = createOperationRegistry([{ operations: [greet] }])
    const result = await call(registry, "demo.greet", { name: 1 }, "all")
    expect(result).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    expect(result.ok === false && result.failure.why).toContain("name")
  })

  it("maps a thrown error in the registry, not in the definition that another bundle holds", async () => {
    const error = Object.assign(new Error("The store is full."), { code: "DEMO_FULL", fix: "Delete a row.", status: 409 })
    const failing = defineOperation({ ...greet, run: () => Promise.reject(error) })
    const registry = createOperationRegistry([{ operations: [failing] }])
    expect(await call(registry, "demo.greet", { name: "Ada" }, "all")).toMatchObject({ failure: { code: "DEMO_FULL", fix: "Delete a row.", status: 409, why: "The store is full." }, ok: false })
    await expect(failing.run({ name: "Ada" }, { app: app("all"), call: registry.call, caller: "http", signal: new AbortController().signal })).rejects.toBe(error)
  })

  it("denies a call outside the section of the access", async () => {
    const registry = createOperationRegistry([{ operations: [greet] }])
    expect(await call(registry, "demo.greet", { name: "Ada" }, ["other"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
  })

  it("lets a read-only grant run reads and dry runs, and refuses writes", async () => {
    const write = defineOperation({ ...done, description: "Write.", input: v.object({ dryRun: v.optional(v.boolean()) }), kind: "write", name: "demo.write", readOnlyWhen: input => input.dryRun === true, run: () => "done", section: "demo" })
    const registry = createOperationRegistry([{ operations: [greet, write] }])
    const readOnly = ["demo:read"]
    expect(await call(registry, "demo.greet", { name: "Ada" }, readOnly)).toMatchObject({ ok: true, output: "hello Ada" })
    expect(await call(registry, "demo.write", { dryRun: true }, readOnly)).toMatchObject({ ok: true, output: "done" })
    const refused = await call(registry, "demo.write", {}, readOnly)
    expect(refused).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(refused.ok === false && refused.failure.fix).toContain('without ":read"')
    expect(await call(registry, "demo.write", {}, ["demo:read", "demo"])).toMatchObject({ ok: true })
    expect(await call(registry, "demo.greet", { name: "Ada" }, ["other:read"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
  })

  it("reads the section from the input when the section is a function", async () => {
    const dynamic = defineOperation({
      description: "Read a section.",
      input: v.object({ section: v.string() }),
      kind: "read",
      mcp: { catalog: true },
      name: "demo.dynamic",
      run: input => input.section,
      section: input => input.section,
    })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    expect(await call(registry, "demo.dynamic", { section: "a" }, ["a"])).toMatchObject({ ok: true })
    expect(await call(registry, "demo.dynamic", { section: "b" }, ["a"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
  })

  it.each(["demo:media", "demo:read", "demo:media:read"])("reserves %s for grants instead of static section ids", (section) => {
    expect(() => defineOperation({ ...greet, section })).toThrow("section ids cannot contain ':'")
    expect(() => defineOperation({ ...greet, scope: () => "store", section })).toThrow("section ids cannot contain ':'")
  })

  it.each(["read", "write"] as const)("refuses colon-bearing dynamic sections for %s calls", async (kind) => {
    const run = vi.fn(() => "done")
    const dynamic = defineOperation({ ...greet, ...done, input: v.object({ section: v.string() }), kind, run, section: input => input.section })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    for (const section of ["demo:media", "demo:read", "demo:media:read"]) {
      for (const access of [["demo"], [section], [`${section}:read`], "all"] as const) {
        expect(await call(registry, "demo.greet", { section }, access)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
      }
      expect(operationSection(dynamic, { section })).toBeUndefined()
    }
    expect(run).not.toHaveBeenCalled()
    expect(await call(registry, "demo.greet", { section: "demo" }, ["demo"])).toMatchObject({ ok: true })
    expect(await call(registry, "demo.greet", { section: "demo" }, ["demo:read"])).toMatchObject({ ok: kind === "read" })
  })

  it("applies the scope only after validating the section from the input", async () => {
    const dynamic = defineOperation({ ...greet, ...done, input: v.object({ section: v.string() }), kind: "write", section: input => input.section, scope: () => "edit", run: () => "done" })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    const edit = ["demo:edit"]
    expect(await call(registry, "demo.greet", { section: "demo" }, edit)).toMatchObject({ ok: true })
    expect(await call(registry, "demo.greet", { section: "other" }, edit)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(operationSection(dynamic, { section: "demo:edit" })).toBeUndefined()
  })

  it("limits a scoped grant to its scope, and lets the section grant every scope", async () => {
    const scoped = { ...done, description: "Use a store.", input: v.object({ store: v.optional(v.string()) }), name: "demo.store", run: () => "done", scope: (input: { store?: string }) => input.store ?? "default", section: "demo" } as const
    const read = defineOperation({ ...scoped, kind: "read" })
    const write = defineOperation({ ...scoped, kind: "write", name: "demo.save" })
    const registry = createOperationRegistry([{ operations: [read, write] }])
    expect(operationSection(read, { store: "media" })).toBe("demo:media")
    expect(operationSection(read, { store: "read" })).toBe("demo")
    expect(operationSection(read, { store: "a:b" })).toBe("demo")

    const media = ["demo:media"]
    expect(await call(registry, "demo.save", { store: "media" }, media)).toMatchObject({ ok: true, output: "done" })
    const refused = await call(registry, "demo.save", {}, media)
    expect(refused).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(refused.ok === false && refused.failure.fix).toContain('"demo:default"')
    expect(refused.ok === false && refused.failure.fix).toContain('"demo" (every scope)')
    expect(await call(registry, "demo.save", { store: "read" }, media)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })

    const mediaRead = ["demo:media:read"]
    expect(await call(registry, "demo.store", { store: "media" }, mediaRead)).toMatchObject({ ok: true })
    expect(await call(registry, "demo.save", { store: "media" }, mediaRead)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })

    for (const sections of [["demo"], "all"] as const) {
      expect(await call(registry, "demo.save", { store: "private" }, sections)).toMatchObject({ ok: true })
    }
    expect(await call(registry, "demo.store", { store: "private" }, ["demo:read"])).toMatchObject({ ok: true })
    expect(await call(registry, "demo.save", { store: "private" }, ["demo:read"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })

    expect(operationListed(app(media).access, write, write)).toBe(true)
    expect(operationListed(app(mediaRead).access, write, write)).toBe(false)
    expect(operationListed(app(mediaRead).access, read, read)).toBe(true)
    const stores = Array.from({ length: 1_000 }, (_, i) => `demo:store-${i}:read`)
    expect(operationListed(app(stores).access, write, write)).toBe(false)
    expect(operationListed(app([...stores, "other:media"]).access, write, write)).toBe(false)
    expect(operationListed(app([...stores, "demo:media"]).access, write, write)).toBe(true)
    expect(operationListed(app(stores).access, write, { kind: "write", readOnly: true })).toBe(true)
    expect(operationListed(app(["other:media"]).access, read, read)).toBe(false)
    expect(operationListed(app(media).access, greet, greet)).toBe(false)
  })

  it("rejects a scope without a section id", () => {
    expect(() => defineOperation({ description: "Scope.", input: v.object({}), kind: "read", name: "demo.scope", run: () => null, scope: () => "a", section: false })).toThrow("scope needs a section id")
  })

  it("denies an unresolved dynamic section even with access to all sections", async () => {
    const run = vi.fn(() => "done")
    const dynamic = defineOperation({
      description: "Read a known section.",
      input: v.object({ section: v.string() }),
      kind: "read",
      mcp: { catalog: true },
      name: "demo.dynamic",
      run,
      section: input => input.section === "demo" ? "demo" : undefined,
    })
    const registry = createOperationRegistry([{ operations: [dynamic] }])
    for (const sections of ["all", ["demo"], ["demo:read"]] as const) {
      expect(await call(registry, "demo.dynamic", { section: "unknown" }, sections)).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    }
    expect(run).not.toHaveBeenCalled()
    expect(await call(registry, "demo.dynamic", { section: "demo" }, "all")).toMatchObject({ ok: true, output: "done" })
  })

  it("returns a coded failure for an invalid operation target without dispatch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(await callOperation({ env: {}, fetch, url: "not a URL" }, "demo.greet", { name: "Ada" })).toMatchObject({ failure: { code: "INTERNAL_R0024" }, ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([true, false])("signs only without a discovered project root, and sends no bearer token or cookie (discovered: %s)", async discovered => {
    const { privateKey } = await createConsoleKeyPair()
    const env = {
      VITEHUB_CONSOLE_AUTHORIZATION: "Bearer token",
      VITEHUB_CONSOLE_COOKIE: "session=token",
      VITEHUB_CONSOLE_PRIVATE_KEY_CI: privateKey,
    }
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ changed: "no", durationMs: 0, ok: true, operation: "demo.greet", output: "done" }))
    expect(await callOperation({ env, fetch, url: "http://localhost:5173", ...(discovered ? { roots: ["/app"] } : {}) }, "demo.greet", { name: "Ada" })).toMatchObject({ ok: true })
    const headers = new Headers(fetch.mock.calls[0]![1]?.headers)
    expect(headers.has("x-vitehub-signature")).toBe(!discovered)
    for (const header of ["authorization", "cookie"]) expect(headers.has(header), header).toBe(false)
  })

  it("says to upgrade an app that is older than the operation paths", async () => {
    const old = { code: "CONSOLE_NOT_FOUND", docs: "https://vitehub.dev/docs/console/limits-and-errors#error-codes", fix: "Reload the Console to see the current data.", message: "Nothing serves this path. ViteHub routes below /_vitehub have their own paths.", ok: false, status: 404 }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(old, { status: 404 }))
    expect(await callOperation({ env: {}, fetch, url: "https://example.com" }, "demo.greet", { name: "Ada" })).toMatchObject({
      changed: "no",
      failure: { code: "INTERNAL_R0024", fix: expect.stringContaining("Upgrade vite-hub in the app"), status: 502, why: "https://example.com runs an older vite-hub than this command, so it did not run demo.greet." },
      ok: false,
    })
  })

  it("reads a refusal without a failure as no ViteHub answer", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ code: "OLD", message: "No.", ok: false }, { status: 403 }))
    expect(await callOperation({ env: {}, fetch, url: "https://example.com" }, "demo.greet", { name: "Ada" })).toMatchObject({
      failure: { code: "INTERNAL_R0024", status: 403, why: expect.stringContaining("did not answer as a ViteHub app (HTTP 403)") },
      ok: false,
    })
  })

  it("keeps the HTTP failure when diagnostic fields cannot convert to text", () => {
    const error = Object.assign(new Error("The store is full."), {
      code: { toString: false }, docs: Object.create(null), fix: "Delete a row.", status: 409,
    })
    expect(toOperationFailure(error)).toEqual({ code: "OPERATION_REJECTED", fix: "Delete a row.", status: 409, why: "The store is full." })
  })

  it("drops the details of a server error", () => {
    expect(toOperationFailure(Object.assign(new Error("Down."), { details: { host: "db" }, status: 503 }))).not.toHaveProperty("details")
  })

  it.each([true, false])("says to pass --url when a dev server that the command found asks for sign-in (found: %s)", async found => {
    const fix = "For the CLI, set `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`."
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ changed: "no", durationMs: 0, failure: { code: "CONSOLE_SIGNATURE_MISSING", fix, status: 401, why: "This request is not signed." }, ok: false, operation: "demo.greet" }, { status: 401 }))
    const result = await callOperation({ env: {}, fetch, url: "http://localhost:5173", ...(found ? { roots: ["/app"] } : {}) }, "demo.greet", { name: "Ada" })
    expect(result).toMatchObject({
      failure: {
        code: "CONSOLE_SIGNATURE_MISSING",
        fix: found ? `Pass --url http://localhost:5173 to send credentials. A command sends none to the dev server that it finds. ${fix}` : fix,
        status: 401,
      },
      ok: false,
    })
  })

  it("returns a coded failure when the operation response body is interrupted", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":true,"output":'))
        controller.error(new Error("Connection reset"))
      },
    })))
    expect(await callOperation({ env: {}, fetch, url: "https://example.com" }, "demo.greet", { name: "Ada" })).toMatchObject({ failure: { code: "INTERNAL_R0024", why: expect.stringContaining("Connection reset") }, ok: false })
  })

  it("keeps the diagnostic fields of a thrown error", async () => {
    const failing = defineOperation({
      ...done,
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
    expect(await call(registry, "demo.fail", {}, [])).toMatchObject({
      failure: { code: "DEMO_R0001", details: { id: 1 }, fix: "Save a draft first.", status: 409, why: "Nothing to publish." }, ok: false,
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
    const second = defineOperation({ ...greet, cli: { command: ["agents", "list"] }, name: "invocations.list", section: "agents" })
    expect(() => createOperationRegistry([{ operations: [first, second] }])).toThrowError(OperationDefinitionError)
    expect(() => createOperationRegistry([{ operations: [first, second] }])).toThrowError(/CLI command "agents list" is already the command of agents.list/)
    const moved = defineOperation({ ...second, cli: { command: ["invocations", "list"] } })
    expect(operationCliPath(moved)).toEqual({ command: "list", namespace: "invocations" })
    expect(() => createOperationRegistry([{ operations: [first, moved] }])).not.toThrow()
  })

  it("rejects a request limit below the default and a key that clashes with a CLI flag", () => {
    expect(() => defineOperation({ ...greet, http: { maxBytes: 1024 } })).toThrowError(/can only raise the limit above 65536 bytes/)
    expect(defineOperation({ ...greet, http: { maxBytes: 128 * 1024 } }).http?.maxBytes).toBe(128 * 1024)
    for (const key of ["timeout", "json", "yes", "input", "format", "readOnly"]) {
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

  it("allows a key that names a CLI flag only when the operation has no CLI command", () => {
    const input = v.object({ timeout: v.string() }) as never
    expect(defineOperation({ ...greet, exclude: { cli: "Agents call it." }, input })).toMatchObject({ exclude: { cli: "Agents call it." } })
    expect(() => defineOperation({ ...greet, cli: { positional: ["timeout"] }, input })).toThrowError(/input key "timeout" is a CLI flag/)
  })

  it("checks reserved CLI flags directly on Valibot object schemas without running JSON Schema conversion", () => {
    expect(() => defineOperation({ ...greet, input: v.strictObject({ timeout: v.string() }) as never })).toThrowError(/input key "timeout" is a CLI flag/)
    expect(() => defineOperation({ ...greet, input: v.looseObject({ readOnly: v.boolean() }) as never })).toThrowError(/input key "readOnly" is a CLI flag/)
    expect(() => defineOperation({ ...greet, input: v.objectWithRest({ json: v.boolean() }, v.string()) as never })).toThrowError(/input key "json" is a CLI flag/)
    const customSchema = {
      "~standard": {
        jsonSchema: {
          input: () => ({ properties: { json: { type: "boolean" } }, type: "object" }),
          output: () => ({ properties: { json: { type: "boolean" } }, type: "object" }),
        },
        validate: (value: unknown) => ({ value }),
        vendor: "custom",
        version: 1 as const,
      },
    }
    expect(() => defineOperation({ ...greet, input: customSchema as never })).toThrowError(/input key "json" is a CLI flag/)
    const spy = vi.fn(() => ({ properties: { name: { type: "string" } }, type: "object" }))
    const base = v.object({ name: v.string() })
    const instrumented = { ...base, "~standard": { ...base["~standard"], jsonSchema: { input: spy, output: spy } } }
    defineOperation({ ...greet, input: instrumented as never })
    expect(spy).not.toHaveBeenCalled()
  })

  it("hashes a project root the same with or without a trailing slash", () => {
    expect(projectRootHash("/home/app")).toBe(projectRootHash("/home/app/"))
    expect(projectRootHash("/home/app")).not.toBe(projectRootHash("/home/other"))
  })

  it("keeps readOnlyWhen for the CLI and agents", () => {
    const publish = defineOperation({ ...greet, kind: "destructive", name: "demo.publish", readOnlyWhen: () => true })
    expect(publish.readOnlyWhen?.({ name: "x" })).toBe(true)
  })

  it("keeps the MCP tool, title, and text format of an operation", () => {
    const titled = defineOperation({ ...greet, mcp: { format: () => "Hello.", title: "Greet someone", tool: "greet" } })
    expect(titled.mcp).toMatchObject({ title: "Greet someone", tool: "greet" })
    expect(createOperationRegistry([{ operations: [titled] }]).get("demo.greet")?.mcp).toMatchObject({ tool: "greet" })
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
