import { agentWithSkills, codexDriver, defineAgent } from "@vite-hub/agent"
import { skills } from "@vite-hub/agent/capabilities"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { beforeEach, expect, it, vi } from "vitest"

import { operationRpcBody, operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { skillSource } from "../src/skills.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAgentDefinitions } from "../src/console/runtime/server/agents.ts"
import { installConsoleEnv } from "../src/console/runtime/server/env.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"

const projectRoot = "/console-empty-sections-test"

beforeEach(() => {
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(projectRoot, invocations)
  installConsoleAgentDefinitions([], { invocations })
  installConsoleEnv(projectRoot, { entries: [] })
  installConsoleSections(projectRoot, ["agents", "skills", "channels", "env"])
})

function call(operation: string) {
  return handleConsoleRpcRequest(new Request("http://vitehub.local/_vitehub/rpc", {
    body: operationRpcBody(operation, {}),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
    method: "POST",
  }))
}

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

it("hides empty sections through RPC while keeping their readers available", async () => {
  const sections = await call("sections.list")
  expect(sections.status).toBe(200)
  await expect(operationRpcResponseResult(sections)).resolves.toMatchObject({ ok: true, value: { sections: ["agents"] } })

  const env = await call("env.get")
  expect(env.status).toBe(200)
  await expect(operationRpcResponseResult(env)).resolves.toMatchObject({ ok: true, value: { entries: [] } })
})

it("filters empty sections within the installed navigation without removing operations", async () => {
  installConsoleSections(projectRoot, ["agents", "skills", "channels", "env"], ["env"])

  const sections = await call("sections.list")
  expect(sections.status).toBe(200)
  await expect(operationRpcResponseResult(sections)).resolves.toMatchObject({ ok: true, value: { sections: [] } })

  const env = await call("env.get")
  expect(env.status).toBe(200)
  await expect(operationRpcResponseResult(env)).resolves.toMatchObject({ ok: true, value: { entries: [] } })
})

it("shows bundled Skills and declared Env through the operation reader", async () => {
  const definition = agentWithSkills(defineAgent({ driver: codexDriver(), runtime: false }), {
    review: "# Review\n\nRead the evidence.\n",
  })
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(projectRoot, invocations)
  installConsoleAgentDefinitions([{ definition, fallbackName: "reviewer" }], { invocations })
  installConsoleEnv(projectRoot, { entries: [{
    path: "env.server.token", source: "env", secret: true, required: true, hasDefault: false,
  }] })

  const sections = await call("sections.list")
  expect(sections.status).toBe(200)
  await expect(operationRpcResponseResult(sections)).resolves.toMatchObject({ ok: true, value: { sections: ["agents", "skills", "env"] } })
})

it("shows inherited Skill pins without loading private files or exposing Source settings", async () => {
  const load = vi.fn(async () => { throw new Error("Cannot read the library") })
  const source = { ...skillSource({ name: "review", revision: "team/review@3", load }), token: "private" }
  const parent = defineAgent({
    driver: codexDriver(),
    runtime: false,
    workspace: { materialize: "none" },
    capabilities: [skills({ id: "skills.review", path: ".agents/skills/review", source })],
  })
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(projectRoot, invocations)
  installConsoleAgentDefinitions([
    { definition: defineAgent({ driver: codexDriver(), runtime: false }), fallbackName: "empty" },
    { definition: defineAgent({ extends: parent }), fallbackName: "reviewer" },
  ], { invocations })

  expect(await operationRpcResponseResult(await call("sections.list"))).toMatchObject({ value: { sections: ["agents", "skills"] } })
  const result = await operationRpcResponseResult(await call("skills.inspect"))
  expect(result).toEqual({ ok: true, value: {
    agent: "reviewer", agents: ["empty", "reviewer"], files: [],
    pins: [{ name: "review", revision: "team/review@3", path: ".agents/skills/review" }],
  } })
  expect(load).not.toHaveBeenCalled()
})
