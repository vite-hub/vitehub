import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { agentWithSkills, codexDriver, defineAgent } from "@vite-hub/agent"
import { skills } from "@vite-hub/agent/capabilities"
import { createWorkspace, defineWorkspace } from "@vite-hub/workspace"
import { skillSource, type SkillSettingsStore } from "../src/skills.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAgentDefinitions } from "../src/console/runtime/server/agents.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { requestConsole } from "../src/console/runtime/client/request.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcBody, operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"

const unicodeContent = "é🙂\ud800"
function install() {
  const definition = agentWithSkills(defineAgent({ driver: codexDriver(), runtime: false, workspace: {} }), {
    review: {
      "SKILL.md": "# Review\n\nRead the evidence.\n",
      "references/evidence.md": "# Evidence\n",
      "logo.png": new Uint8Array([0xff, 0]),
      "large.txt": "x".repeat(512 * 1024 + 1),
      "unicode.md": unicodeContent,
    },
  })
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(process.cwd(), invocations)
  installConsoleAgentDefinitions([{ definition, fallbackName: "reviewer" }, { definition: defineAgent({ driver: codexDriver(), runtime: false }), fallbackName: "empty" }], {
    invocations,
  })
}
function call(query: Record<string, string> = {}, operation = "skills.inspect") {
  return handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc", {
    method: "POST", headers: { [consoleRpcHeader]: "1", "content-type": "application/json" },
    body: operationRpcBody(operation, query),
  }))
}
afterEach(() => { vi.unstubAllGlobals(); installConsoleAccess({ mode: "open" }) })

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("Console bundled Skills", () => {
  it("lists composed Skills and supporting files without returning content", async () => {
    install()
    const response = await call({ agent: "reviewer" })
    expect(response.status).toBe(200)
    const result = await operationRpcResponseResult(response)
    expect(result).toMatchObject({ ok: true, value: { agent: "reviewer", agents: ["empty", "reviewer"], files: [
      { path: ".agents/skills/review/large.txt", size: 524289 },
      { path: ".agents/skills/review/logo.png", size: 2 },
      { path: ".agents/skills/review/references/evidence.md", size: 11 },
      { path: ".agents/skills/review/SKILL.md", size: 29 },
      { path: ".agents/skills/review/unicode.md", size: new TextEncoder().encode(unicodeContent).byteLength },
    ] } })
    expect(JSON.stringify(result)).not.toContain("Read the evidence")
  })
  it("reads the exact composed file through the browser RPC client while invocation is disabled", async () => {
    install()
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => handleConsoleRpcRequest(new Request(new URL(input, "http://vitehub.local"), init)))
    await expect(requestConsole("/_vitehub/api/skills", { query: { agent: "reviewer", path: ".agents/skills/review/SKILL.md" } })).resolves.toEqual({ path: ".agents/skills/review/SKILL.md", content: "# Review\n\nRead the evidence.\n", size: 29 })
  })
  it("opens the first Agent that bundles Skills when no Agent is chosen", async () => {
    install()
    expect(await operationRpcResponseResult(await call())).toMatchObject({ ok: true, value: { agent: "reviewer", agents: ["empty", "reviewer"] } })
  })
  it("returns an honest empty catalog for an Agent without bundled Skills", async () => {
    install()
    expect(await operationRpcResponseResult(await call({ agent: "empty" }))).toMatchObject({ ok: true, value: { agent: "empty", files: [] } })
  })
  it.each(["../secret", "/etc/passwd", ".agents/skills/review/missing.md"])("cannot read an unbundled file: %s", async path => {
    install()
    expect((await call({ agent: "reviewer", path })).status).toBe(404)
  })
  it("rejects unknown Agents, oversized text, and binary previews", async () => {
    install()
    expect((await call({ agent: "unknown" })).status).toBe(404)
    expect((await call({ agent: "reviewer", path: ".agents/skills/review/large.txt" })).status).toBe(413)
    expect((await call({ agent: "reviewer", path: ".agents/skills/review/logo.png" })).status).toBe(415)
  })
  it("checks Console access before returning any files", async () => {
    install()
    installConsoleAccess({ mode: "open", authorize: () => false })
    const response = await call({ agent: "reviewer" })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain(".agents/skills")
  })
  it("does not expose Skills to a user limited to another Console section", async () => {
    install()
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["agents"] }) })
    const response = await call({ agent: "reviewer" })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain(".agents/skills")
  })
  it("allows read-only Skills access to inspect bundled files", async () => {
    install()
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["skills:read"] }) })
    const response = await call({ agent: "reviewer", path: ".agents/skills/review/SKILL.md" })
    expect(response.status).toBe(200)
    expect(await operationRpcResponseResult(response)).toMatchObject({ ok: true, value: { content: "# Review\n\nRead the evidence.\n" } })
  })
})

function managedSkills() {
  const values = new Map<string, string[]>()
  const store: SkillSettingsStore = {
    get: async key => [undefined, values.get(key)],
    set: async (key, value) => {
      values.set(key, value)
      return [undefined, undefined]
    },
  }
  const path = "skills/review"
  const list = vi.fn(() => ["v1", "v2", "broken"])
  const load = vi.fn(async ({ revision }: { revision: string }) => {
    if (revision === "broken") throw new Error("private library detail")
    return { revision, files: { "SKILL.md": `---\nname: review\ndescription: Check work.\n---\n${revision}` } }
  })
  function definition(agent: string) {
    const source = skillSource({ name: "review", revision: "v1", load, revisions: { agent, store, list } })
    return defineAgent({ driver: codexDriver(), runtime: false, workspace: { materialize: "none" }, capabilities: [skills({ path, source })] })
  }
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(process.cwd(), invocations)
  installConsoleAgentDefinitions(["stable", "preview"].map(agent => ({ definition: definition(agent), fallbackName: agent })), { invocations })
  const select = (expected: string, revision: string) => call({ agent: "preview", path, expected, revision }, "skills.select")
  const workspace = (agent: string) => createWorkspace({
    name: agent, ...defineWorkspace({ store: { driver: "memory" }, sources: definition(agent).sources }),
  })
  return { path, list, load, select, values, workspace }
}

it("validates a revision, persists it per Agent and rolls back without changing an open Workspace", async () => {
  const { path, load, select, workspace } = managedSkills()
  const file = path + "/SKILL.md"
  const existing = workspace("preview")
  expect(await existing.readFile(file)).toContain("v1")
  expect((await select("v1", "v2")).status).toBe(200)
  expect(load).toHaveBeenCalledTimes(2)
  expect(await operationRpcResponseResult(await call({ agent: "preview" }))).toMatchObject({
    value: { pins: [{ revision: "v2", previous: "v1", choices: ["v1", "v2", "broken"] }] },
  })
  expect(await workspace("preview").readFile(file)).toContain("v2")
  expect(await workspace("stable").readFile(file)).toContain("v1")
  expect(await existing.readFile(file)).toContain("v1")
  expect((await select("v1", "broken")).status).toBe(409)
  expect((await select("v2", "v1")).status).toBe(200)
  expect(await workspace("preview").readFile(file)).toContain("v1")
})

it("keeps the active revision on invalid, unavailable or read-only selections", async () => {
  const { list, load, select, values } = managedSkills()
  expect((await select("v1", "unknown")).status).toBe(400)
  expect(load).not.toHaveBeenCalled()
  const broken = await select("v1", "broken")
  expect(broken.status).toBe(503)
  expect(await broken.text()).not.toContain("private library detail")
  installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["skills:read"] }) })
  list.mockClear()
  expect(await (await call({ agent: "preview" })).text()).not.toContain("choices")
  expect((await select("v1", "v2")).status).toBe(403)
  expect(list).not.toHaveBeenCalled()
  expect(values.size).toBe(0)
})

it("serializes edits to a Source and withdraws rollback when the library removes a revision", async () => {
  const { list, load, select } = managedSkills()
  const responses = await Promise.all([select("v1", "v2"), select("v1", "v2")])
  expect(responses.map(response => response.status).sort()).toEqual([200, 409])
  list.mockReturnValue(["v2"])
  const catalog = await operationRpcResponseResult(await call({ agent: "preview" }))
  expect(catalog).toMatchObject({ value: { pins: [{ revision: "v2", choices: ["v2"] }] } })
  expect(JSON.stringify(catalog)).not.toContain("previous")
  expect((await select("v2", "v1")).status).toBe(400)
  expect(load).toHaveBeenCalledTimes(1)
})
