import * as v from "valibot"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { defineOperation } from "@vite-hub/internal/operations"

import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { narrowConsoleSections } from "../src/console/runtime/server/access-policy.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { consoleTestKey, signedRpcRequest } from "./support/console-signature.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

import type { ConsoleCaller, ConsoleSigningKey } from "@vite-hub/internal/console-signature"
import type { ConsoleAuthorize } from "../src/console/auth.ts"
import type { ConsoleProject } from "../src/console/runtime/server/project.ts"

function fixture(name: string, section: string, kind: "read" | "write" = "read", run: () => unknown = () => null) {
  return defineOperation({ description: "Fixture.", input: v.object({}), kind, mcp: { catalog: true }, name, report: () => "Done.", run, section })
}

const list = vi.fn(() => [{ status: "open" }, { status: "resolved" }])
const operations = [
  fixture("comments.list", "comments", "read", list),
  fixture("comments.resolve", "comments", "write"),
  fixture("kv.list", "kv"),
  fixture("kv.set", "kv", "write"),
  fixture("site.pages", "site"),
]
const reveal = defineOperation({ description: "Fixture.", exclude: { mcp: "A secret stays out of the model's context." }, input: v.object({}), kind: "read", name: "kv.reveal", run: () => null, section: "kv" })
let key: ConsoleSigningKey

async function call(operation: string, caller: ConsoleCaller, input?: Record<string, unknown>): Promise<{ status: number, value?: unknown }> {
  const response = await handleConsoleRpcRequest(await signedRpcRequest({ caller, key, operation, ...(input ? { input } : {}) }))
  const result = await operationRpcResponseResult(response) as { value?: unknown }
  return { status: response.status, value: result.value }
}

async function project(caller: ConsoleCaller): Promise<{ status: number, value?: ConsoleProject }> {
  return await call("project.get", caller) as { status: number, value?: ConsoleProject }
}

function member(sections?: readonly string[]): ConsoleCaller {
  return { team: { id: "t", role: "member" }, user: { id: "ada" }, via: "console", ...(sections ? { sections } : {}) }
}

function token(authorize?: ConsoleAuthorize) {
  installConsoleAccess({ mode: "token", ...(authorize ? { authorize } : {}) })
}

beforeEach(async () => {
  const test = await consoleTestKey()
  key = test.key
  for (const [name, value] of Object.entries(test.env)) vi.stubEnv(name, value)
  installConsoleSections("/work/app", ["comments", "kv", "site"])
  installConsoleOperations([{ operations }])
  list.mockClear()
})

afterEach(() => {
  vi.unstubAllEnvs()
  installConsoleAccess({ mode: "open" })
  installConsoleOperations([])
  installConsoleSections("/work/app", [])
})

describe("sections of a signed Console caller", () => {
  it("leaves callers without sections and CLI signers untouched", async () => {
    token()
    for (const caller of [member(), { via: "cli" } as const]) {
      const { status, value } = await project(caller)
      expect(status).toBe(200)
      expect(value?.sections).toEqual(["comments", "kv", "site"])
      expect(value?.operations).toEqual(expect.arrayContaining(["comments.resolve", "kv.set", "site.pages"]))
    }
    token(() => ({ sections: ["kv:read"] }))
    expect((await project(member())).value?.sections).toEqual(["kv"])
  })

  it("reports the supported member limits only for sections the caller can see", async () => {
    installConsoleSections("/work/app", ["content", "site", "kv"])
    token(() => ({ sections: ["content", "site"] }))
    expect((await project(member())).value?.supportedSectionLimits).toEqual(["content:read", "content:edit", "content", "site:read", "site"])
  })

  it("lets a member read Comments over RPC, and refuses the sections and writes it did not ask for", async () => {
    token()
    const reader = member(["comments:read"])
    const { status, value } = await project(reader)
    expect(status).toBe(200)
    expect(value?.sections).toEqual(["comments"])
    expect(value?.comments).toEqual({ open: 1 })
    expect(value?.operations).toContain("comments.list")
    expect(value?.operations).not.toContain("comments.resolve")
    expect(value?.operations).not.toContain("kv.list")
    await expect(call("comments.list", reader)).resolves.toMatchObject({ status: 200 })
    await expect(call("comments.resolve", reader)).resolves.toMatchObject({ status: 403 })
    await expect(call("kv.list", reader)).resolves.toMatchObject({ status: 403 })
  })

  it("keeps full and read-only grants inside what console.authorize gives", async () => {
    token(() => ({ sections: ["comments", "kv:read"], grants: ["comments-read"] }))
    const caller = member(["comments", "kv", "site"])
    const { value } = await project(caller)
    expect(value?.sections).toEqual(["comments", "kv"])
    expect(value?.operations).toEqual(expect.arrayContaining(["comments.resolve", "kv.list"]))
    expect(value?.operations).not.toContain("kv.set")
    expect(value?.operations).not.toContain("site.pages")
    await expect(call("comments.resolve", caller)).resolves.toMatchObject({ status: 200 })
    await expect(call("kv.set", caller)).resolves.toMatchObject({ status: 403 })
    await expect(call("site.pages", caller)).resolves.toMatchObject({ status: 403 })
  })

  it("describes only the operations that the caller may call and an Agent may run, on request", async () => {
    installConsoleOperations([{ operations: [...operations, reveal] }])
    token(() => ({ sections: ["kv:read"] }))
    expect((await project(member())).value).not.toHaveProperty("reference")

    const { value } = await call("project.get", member(), { reference: true }) as { value: ConsoleProject }

    expect(value.operations).toContain("kv.reveal")
    const names = value.reference?.map(operation => operation.name)
    expect(names).toContain("kv.list")
    expect(names).not.toContain("kv.reveal")
    expect(names).not.toContain("kv.set")
  })

  it("refuses a caller whose sections do not overlap the app grant", async () => {
    token(() => ({ sections: ["kv"] }))
    await expect(project(member(["comments:read"]))).resolves.toMatchObject({ status: 403 })
    await expect(project(member([]))).resolves.toMatchObject({ status: 403 })
  })

  it("does not run a call that console.authorize refuses", async () => {
    token(() => false)
    await expect(project(member(["comments:read"]))).resolves.toMatchObject({ status: 403 })
  })
})

describe("narrowConsoleSections", () => {
  it("keeps the narrowest grant of each section", () => {
    expect(narrowConsoleSections("all", ["kv", "kv:read", "comments"])).toEqual(["kv:read", "comments"])
    expect(narrowConsoleSections(["comments:read"], ["comments"])).toEqual(["comments:read"])
    expect(narrowConsoleSections(["comments", "kv"], ["comments:read"])).toEqual(["comments:read"])
  })

  it("narrows scoped app grants by their section, and never adds a scope", () => {
    expect(narrowConsoleSections(["blob:media"], ["blob:read"])).toEqual(["blob:media:read"])
    expect(narrowConsoleSections(["blob:media", "blob:media:read"], ["blob"])).toEqual(["blob:media", "blob:media:read"])
    expect(narrowConsoleSections(["blob:media"], ["kv"])).toEqual([])
  })
})
