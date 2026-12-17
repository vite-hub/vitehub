import { createOperationRegistry, defineOperation, installOperationSectionResolver } from "@vite-hub/internal/operations"
import * as v from "valibot"
import { afterEach, describe, expect, it } from "vitest"

import { operations } from "../src/capabilities.ts"
import { applyAgentToolPolicies } from "../src/tool-runtime.ts"

import type { AgentInvoker, AgentCapabilityDefinition, AgentToolDefinition } from "../src/types.ts"

const seen: unknown[] = []
const whoami = defineOperation({
  description: "Say who is calling.",
  input: v.strictObject({ greeting: v.optional(v.string()) }),
  kind: "read", mcp: { catalog: true },
  name: "demo.whoami",
  run: ({ greeting }, { app: { actor, user }, caller }) => {
    seen.push({ actor: actor?.id, caller, user: user?.id })
    return { greeting: greeting ?? "hi", user: user?.id ?? null }
  },
  section: "demo",
})
const rename = defineOperation({
  description: "Rename a thing.",
  input: v.strictObject({ name: v.string() }),
  kind: "write", mcp: { catalog: true }, report: () => "The demo operation finished.",
  name: "demo.rename",
  run: ({ name }) => ({ name }),
  section: "demo",
})
const remove = defineOperation({
  description: "Remove a thing.",
  input: v.strictObject({ dryRun: v.optional(v.boolean()), id: v.string() }),
  kind: "destructive", mcp: { catalog: true }, report: () => "The demo operation finished.",
  name: "demo.remove",
  readOnlyWhen: input => input.dryRun === true,
  run: ({ id }) => {
    if (id === "locked") throw Object.assign(new Error("The thing is locked."), { code: "DEMO_R0001", fix: "Unlock it first.", status: 409 })
    if (id === "boom") throw Object.assign(new Error("Storage is down."), { code: "DEMO_R0002", status: 500 })
    return { id }
  },
  section: "demo",
})
const other = defineOperation({ ...whoami, name: "other.whoami", section: "other" })
const lease = defineOperation({
  description: "Report the lease setting.",
  input: v.strictObject({}),
  kind: "write", mcp: { catalog: true }, report: () => "The demo operation finished.",
  name: "demo.lease",
  run: (_input, ctx) => ({ caller: ctx.caller, overrideLeases: ctx.app.overrideLeases ?? false, sections: ctx.app.access.sections }),
  section: "demo",
})
const exportOperation = defineOperation({
  description: "Export a conversation.",
  input: v.strictObject({}),
  kind: "read", mcp: { catalog: true },
  name: "conversations.export",
  run: (_input, context) => ({ conversations: context.app.conversations ?? null }),
  section: "conv",
})
const registry = createOperationRegistry([{ operations: [whoami, rename, remove, other, lease, exportOperation] }])

afterEach(() => installOperationSectionResolver(undefined))

const actor: AgentInvoker = { id: "user_1", kind: "authUser", meta: { authUserId: "user_1" } }
const auth = { user: async (value: AgentInvoker | undefined) => value?.meta?.authUserId === "user_1" ? { id: "user_1", name: "Ada" } : null }

async function tools(capability: AgentCapabilityDefinition): Promise<Record<string, AgentToolDefinition>> {
  if (!(capability.tools instanceof Function)) throw new Error("operations() must resolve tools from the Invocation context")
  return await capability.tools({ invoker: actor, agentIdentity: { name: "editor" }, capabilities: { auth }, context: new Map() } as never) as Record<string, AgentToolDefinition>
}

describe("operations capability", () => {
  it("exposes the included operations as tools named after them", async () => {
    const resolved = await tools(operations({ include: ["demo.*"], registry }))
    expect(Object.keys(resolved)).toEqual(["demo_lease", "demo_remove", "demo_rename", "demo_whoami"])
    expect(resolved.demo_whoami).toMatchObject({ description: "Say who is calling.", inputSchema: { properties: { greeting: { type: "string" } }, type: "object" } })
  })

  it("runs the operation as the user that the Actor stands for", async () => {
    const resolved = await tools(operations({ include: ["demo.whoami"], registry }))
    const result = await resolved.demo_whoami!.execute!({ greeting: "hello" } as never, {})
    expect(result).toEqual({ greeting: "hello", user: "user_1" })
    expect(seen.at(-1)).toEqual({ actor: "user_1", caller: "agent", user: "user_1" })
  })

  it("asks for approval of write and destructive operations by default, and as approve says", async () => {
    const decide = async (capability: AgentCapabilityDefinition, name: string, input: unknown = { id: "a" }) => {
      const policy = (await tools(capability))[name]!.policy
      return policy instanceof Function ? await policy({ input, name }) : policy
    }
    expect(await decide(operations({ include: ["demo.*"], registry }), "demo_remove")).toBe("require-approval")
    expect(await decide(operations({ include: ["demo.*"], registry }), "demo_rename")).toBe("require-approval")
    expect(await decide(operations({ include: ["demo.*"], registry }), "demo_whoami")).toBe("allow")
    expect(await decide(operations({ approve: "destructive", include: ["demo.*"], registry }), "demo_rename")).toBe("allow")
    expect(await decide(operations({ approve: "destructive", include: ["demo.*"], registry }), "demo_remove")).toBe("require-approval")
    expect(await decide(operations({ approve: "never", include: ["demo.*"], registry }), "demo_remove")).toBe("allow")
    expect(await decide(operations({ approve: ["demo.rename"], include: ["demo.*"], registry }), "demo_rename")).toBe("require-approval")
  })

  it("lets a Workflow retry run an interrupted read again, and no write", async () => {
    const resolved = await tools(operations({ include: ["demo.*"], registry }))
    expect(resolved.demo_whoami!.replay).toBe("safe")
    expect(resolved.demo_rename!.replay).toBeUndefined()
    expect(resolved.demo_remove!.replay).toBeUndefined()
  })

  it("passes the conversations setting to the operations, and checks it", async () => {
    const read = async (options: { conversations?: "all" | "participant" }) => (await (await tools(operations({ include: ["conversations.export"], registry, ...options }))).conversations_export!.execute!({} as never, {}))
    expect(await read({})).toEqual({ conversations: null })
    expect(await read({ conversations: "participant" })).toEqual({ conversations: "participant" })
    expect(await read({ conversations: "all" })).toEqual({ conversations: "all" })
    expect(() => operations({ conversations: "everyone" as never, include: ["conversations.export"], registry })).toThrow()
  })

  it("always asks for approval of a conversation export, unless approve is never", async () => {
    const decide = async (approve: "all" | "destructive" | "never" | "write" | undefined) => {
      const policy = (await tools(operations({ conversations: "all", include: ["conversations.export"], registry, ...(approve ? { approve } : {}) }))).conversations_export!.policy
      return policy instanceof Function ? await policy({ input: {}, name: "conversations_export" }) : policy
    }
    expect(await decide(undefined)).toBe("require-approval")
    expect(await decide("destructive")).toBe("require-approval")
    expect(await decide("write")).toBe("require-approval")
    expect(await decide("all")).toBe("require-approval")
    expect(await decide("never")).toBe("allow")
  })

  it("runs a dry run without approval, since the operation says that it only reads", async () => {
    const policy = (await tools(operations({ include: ["demo.remove"], registry }))).demo_remove!.policy
    if (!(policy instanceof Function)) throw new Error("expected a policy function")
    expect(await policy({ input: { dryRun: true, id: "a" }, name: "demo_remove" })).toBe("allow")
    expect(await policy({ input: { id: "a" }, name: "demo_remove" })).toBe("require-approval")
  })

  it("runs a call that skipped approval as read-only, so a second parse cannot make it a write", async () => {
    let parses = 0
    const normalized = defineOperation({
      description: "Normalize a dry run.", input: v.object({ options: v.optional(v.object({ dryRun: v.pipe(v.boolean(), v.transform(() => ++parses === 1)) }), { dryRun: false }) }),
      kind: "destructive", mcp: { catalog: true }, report: () => "The demo operation finished.", name: "demo.normalized", readOnlyWhen: input => input.options.dryRun, run: input => input, section: "demo",
    })
    const resolved = applyAgentToolPolicies(await tools(operations({ include: ["demo.normalized"], registry: createOperationRegistry([{ operations: [normalized] }]) })))!
    await expect(resolved.demo_normalized!.execute!({ options: { dryRun: true } }, {})).resolves.toMatchObject({ error: { code: "WHOCALLS_READ_ONLY" }, ok: false })
    expect(parses).toBe(2)
  })

  it("keeps two calls that share one input object read-only", async () => {
    let parses = 0
    const normalized = defineOperation({
      description: "Normalize a dry run.", input: v.object({ dryRun: v.pipe(v.boolean(), v.transform(() => ++parses <= 2)) }),
      kind: "destructive", mcp: { catalog: true }, report: () => "The demo operation finished.", name: "demo.normalized", readOnlyWhen: input => input.dryRun, run: input => input, section: "demo",
    })
    const resolved = applyAgentToolPolicies(await tools(operations({ include: ["demo.normalized"], registry: createOperationRegistry([{ operations: [normalized] }]) })))!
    const input = { dryRun: true }
    const results = await Promise.all([resolved.demo_normalized!.execute!(input, {}), resolved.demo_normalized!.execute!(input, {})])
    expect(results).toMatchObject([{ error: { code: "WHOCALLS_READ_ONLY" }, ok: false }, { error: { code: "WHOCALLS_READ_ONLY" }, ok: false }])
  })

  it("returns invalid nested input as a coded result before evaluating readOnlyWhen", async () => {
    const nested = defineOperation({
      description: "Validate a dry run.", input: v.object({ options: v.object({ dryRun: v.boolean() }) }),
      kind: "destructive", mcp: { catalog: true }, report: () => "The demo operation finished.", name: "demo.nested", readOnlyWhen: input => input.options.dryRun, run: input => input, section: "demo",
    })
    const resolved = applyAgentToolPolicies(await tools(operations({ include: ["demo.nested"], registry: createOperationRegistry([{ operations: [nested] }]) })))!
    await expect(resolved.demo_nested!.execute!({}, {})).resolves.toMatchObject({ ok: false, error: { code: "WHOCALLS_INVALID_INPUT" } })
  })

  it("requires approval when a transform turns a raw dry run into a write", async () => {
    const normalized = defineOperation({
      description: "Normalize a write.", input: v.object({ dryRun: v.pipe(v.boolean(), v.transform(value => !value)) }),
      kind: "destructive", mcp: { catalog: true }, report: () => "The demo operation finished.", name: "demo.normalized", readOnlyWhen: input => input.dryRun, run: input => input, section: "demo",
    })
    const resolved = applyAgentToolPolicies(await tools(operations({ include: ["demo.normalized"], registry: createOperationRegistry([{ operations: [normalized] }]) })))!
    await expect(resolved.demo_normalized!.execute!({ dryRun: true }, {})).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" })
  })

  it("offers only the operations of sections that console.authorize allows for the user", async () => {
    const calls: unknown[] = []
    installOperationSectionResolver(async (call) => {
      calls.push(call)
      return call.user?.id === "user_1" ? ["demo"] : []
    })
    const resolved = await tools(operations({ include: ["*"], registry }))
    expect(Object.keys(resolved)).toEqual(["demo_lease", "demo_remove", "demo_rename", "demo_whoami"])
    expect(calls).toEqual([{ actor, user: { id: "user_1", name: "Ada" } }])
    expect(await resolved.demo_lease!.execute!({} as never, {})).toMatchObject({ caller: "agent", sections: ["demo"] })
    expect(await resolved.demo_whoami!.execute!({} as never, {})).toMatchObject({ user: "user_1" })
  })

  it("offers a read-only section only its reads and dry runs, and refuses a write that gets through", async () => {
    installOperationSectionResolver(async () => ["demo:read"])
    const resolved = await tools(operations({ include: ["demo.*"], registry }))
    expect(Object.keys(resolved)).toEqual(["demo_remove", "demo_whoami"])
    expect(await resolved.demo_whoami!.execute!({} as never, {})).toMatchObject({ user: "user_1" })
    expect(await resolved.demo_remove!.execute!({ dryRun: true, id: "a" } as never, {})).toEqual({ id: "a" })
    expect(await resolved.demo_remove!.execute!({ id: "a" } as never, {})).toMatchObject({ error: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
  })

  it("offers a scoped operation for a scope grant, and runs it only on that scope", async () => {
    const put = defineOperation({
      description: "Store a file.",
      input: v.strictObject({ store: v.optional(v.string()) }),
      kind: "write", mcp: { catalog: true }, report: () => "The demo operation finished.",
      name: "files.put",
      run: ({ store }) => ({ store: store ?? "default" }),
      scope: ({ store }) => store ?? "default",
      section: "files",
    })
    installOperationSectionResolver(async () => ["files:media"])
    const resolved = await tools(operations({ include: ["files.*"], registry: createOperationRegistry([{ operations: [put] }]) }))
    expect(Object.keys(resolved)).toEqual(["files_put"])
    expect(await resolved.files_put!.execute!({ store: "media" } as never, {})).toEqual({ store: "media" })
    expect(await resolved.files_put!.execute!({} as never, {})).toMatchObject({ error: { code: "WHOCALLS_NOT_ALLOWED", fix: expect.stringContaining('"files:default"') }, ok: false })
  })

  it("offers nothing when the user may use no section, and everything without console.authorize", async () => {
    installOperationSectionResolver(async () => [])
    expect(Object.keys(await tools(operations({ include: ["*"], registry })))).toEqual([])
    installOperationSectionResolver(async () => "all")
    expect(Object.keys(await tools(operations({ include: ["other.*"], registry })))).toEqual(["other_whoami"])
    installOperationSectionResolver(undefined)
    expect(Object.keys(await tools(operations({ include: ["other.*"], registry })))).toEqual(["other_whoami"])
  })

  it("offers no sectionless or dynamic tools when authorization denies the user", async () => {
    const sectionless = defineOperation({ ...rename, name: "demo.sectionless", section: false })
    const dynamic = defineOperation({ ...rename, name: "demo.dynamic", section: () => "demo" })
    const registry = createOperationRegistry([{ operations: [sectionless, dynamic] }])
    installOperationSectionResolver(async () => [])
    expect(Object.keys(await tools(operations({ include: ["demo.*"], registry })))).toEqual([])
    installOperationSectionResolver(async () => ["other"])
    const resolved = await tools(operations({ include: ["demo.sectionless"], registry }))
    await expect(resolved.demo_sectionless!.execute!({ name: "allowed" } as never, {})).resolves.toEqual({ name: "allowed" })
  })

  it("lets an Agent override edit leases only when the developer allowed it", async () => {
    const result = async (options: { overrideLeases?: boolean }) => (await (await tools(operations({ include: ["demo.lease"], registry, ...options }))).demo_lease!.execute!({} as never, {})) as { overrideLeases: boolean }
    expect((await result({})).overrideLeases).toBe(false)
    expect((await result({ overrideLeases: true })).overrideLeases).toBe(true)
  })

  it("returns input and conflict failures to the model and throws server failures", async () => {
    const resolved = await tools(operations({ include: ["demo.remove"], registry }))
    expect(await resolved.demo_remove!.execute!({ id: "locked" } as never, {})).toEqual({ error: { code: "DEMO_R0001", fix: "Unlock it first.", message: "The thing is locked." }, ok: false })
    expect(await resolved.demo_remove!.execute!({ id: 1 } as never, {})).toMatchObject({ error: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
    await expect(resolved.demo_remove!.execute!({ id: "boom" } as never, {})).rejects.toMatchObject({ code: "DEMO_R0002" })
  })

  it("rejects options and names that match nothing", async () => {
    expect(() => operations({ include: [] })).toThrowError(/operations\(\) requires/)
    await expect(tools(operations({ include: ["nothing.*"], registry }))).rejects.toThrowError(/matches no operation/)
  })
})
