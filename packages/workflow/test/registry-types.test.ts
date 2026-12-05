import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import ts from "typescript"
import { describe, expect, it } from "vitest"

import { discoverWorkflowDevDefinitions } from "../src/internal/dev-registry.ts"
import { createWorkflowTypes } from "../src/internal/registry-types.ts"

describe("generated Workflow types", () => {
  it.each(["@vite-hub/workflow", "vite-hub/workflow"])("types the name, the payload, and the result of Workflow runs through %s", async (importBase) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-workflow-registry-types-"))
    try {
      await mkdir(join(root, "node_modules/@vite-hub"), { recursive: true })
      await mkdir(join(root, "server/workflows/digest"), { recursive: true })
      await mkdir(join(root, "server/workflows/onboard-user"), { recursive: true })
      await mkdir(join(root, "server/agents/helpdesk"), { recursive: true })
      await writeFile(join(root, "server/agents/helpdesk/agent.ts"), 'export default defineAgent({ runtime: agentWorkflow("support-agent") })\n')
      await symlink(resolve(import.meta.dirname, ".."), join(root, "node_modules/@vite-hub/workflow"), "dir")
      await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }))
      const onboard = join(root, "server/workflows/onboard-user/index.ts")
      const cleanup = join(root, "server/workflows/cleanup.ts")
      const named = join(root, "server/workflows/named.ts")
      const phone = join(root, "server/workflows/phone.ts")
      const stamped = join(root, "server/workflows/stamped.ts")
      await writeFile(onboard, [
        `import { defineWorkflow } from "${importBase}"`,
        "export default defineWorkflow<{ email: string }>({",
        "  run: async (event, step) => {",
        "    const user = await step.do(\"create user\", () => ({ email: event.payload.email, id: `user:${event.payload.email}` }))",
        "    const id: string = user.id",
        "    // @ts-expect-error The payload has `email`, not `name`.",
        "    event.payload.name",
        "    await step.sleep(\"cool down\", \"1 day\")",
        "    return { id }",
        "  },",
        "})",
      ].join("\n"))
      await writeFile(cleanup, `import { defineWorkflow } from "${importBase}"\nexport default defineWorkflow({ run: async () => "done" })\n`)
      await writeFile(named, `import { createWorkflow } from "${importBase}"\nexport const workflow = createWorkflow("named", async () => "done")\n`)
      await writeFile(phone, `import { defineWorkflow } from "${importBase}"\nexport default defineWorkflow<{ phone: string }>({ run: event => event.payload.phone })\n`)
      await writeFile(stamped, `import { defineWorkflow, type WorkflowRunEvent } from "${importBase}"\nexport default defineWorkflow({ run: async (event: WorkflowRunEvent<{ at: Date, email: string }>) => ({ at: new Date(), email: event.payload.email }) })\n`)
      const declaration = join(root, ".vitehub/workflow.d.ts")
      await mkdir(join(root, ".vitehub"), { recursive: true })
      await writeFile(declaration, createWorkflowTypes(declaration, [
        { handler: cleanup, name: "cleanup" },
        { handler: join(root, "server/workflows/digest"), name: "digest" },
        { handler: onboard, name: "onboard-user" },
        { handler: named, name: "named" },
        { handler: phone, name: "phone" },
        { handler: stamped, name: "stamped" },
        ...discoverWorkflowDevDefinitions(root, undefined, true).filter(definition => definition.source === "agent-workflow" || definition.source === "agent-workflow-recovery"),
      ], importBase))
      const entry = join(root, "server/start.ts")
      await writeFile(entry, [
        `import { getWorkflowRun, useWorkflow } from "${importBase}"`,
        'await useWorkflow("onboard-user").start({ email: "ada@example.com" })',
        'useWorkflow("onboard-user").defer({ email: "ada@example.com" }, { delay: "1 hour" })',
        'await useWorkflow("cleanup").start()',
        'await useWorkflow("named").start({ any: "input" })',
        'await useWorkflow("digest").start({ any: "input" })',
        "// @ts-expect-error The payload of onboard-user has `email`.",
        'await useWorkflow("onboard-user").start({ name: "Ada" })',
        "// @ts-expect-error onboard-user requires a payload.",
        'await useWorkflow("onboard-user").start()',
        "// @ts-expect-error No Workflow file is named onboard.",
        'useWorkflow("onboard")',
        'const [, started] = await useWorkflow("stamped").start({ at: new Date(), email: "ada@example.com" })',
        "// @ts-expect-error The start argument still takes a Date.",
        'await useWorkflow("stamped").start({ at: "2026-01-01", email: "ada@example.com" })',
        "const startedEmail: string | undefined = started?.result?.email",
        'const [, stamped] = await useWorkflow("stamped").get("run-1")',
        "const email: string | undefined = stamped?.result?.email",
        "const at: Date | string | null | undefined = stamped?.result?.at",
        "// @ts-expect-error A provider can return a serialized Date.",
        "stamped?.result?.at?.toISOString()",
        "// @ts-expect-error Payloads can also contain a serialized Date.",
        "stamped?.payload?.at?.toISOString()",
        "const payloadEmail: string | undefined = stamped?.payload?.email",
        "// @ts-expect-error The stamped Workflow returns no `name`.",
        "stamped?.result?.name",
        "// @ts-expect-error The payload of stamped has no `phone`.",
        "stamped?.payload?.phone",
        'const [, phoneRun] = await useWorkflow("phone").get("run-1")',
        "const phone: string | undefined = phoneRun?.payload?.phone",
        "const phoneResult: unknown = phoneRun?.result",
        "// @ts-expect-error A definition typed with one type argument returns `unknown`.",
        "const phoneText: string | undefined = phoneRun?.result",
        'const [, cancelled] = await useWorkflow("cleanup").cancel("run-1")',
        "const cleanupResult: string | undefined = cancelled?.result",
        "// @ts-expect-error The cleanup Workflow returns a string.",
        "const cleanupCount: number | undefined = cancelled?.result",
        "// @ts-expect-error Agent Workflows are not in the registry of useWorkflow().",
        'useWorkflow("support-agent")',
        'const [, agent] = await getWorkflowRun("support-agent", "run-1")',
        "// @ts-expect-error Agent payloads do not have standalone Workflow types.",
        "agent?.payload?.email",
        "// @ts-expect-error Agent results do not have standalone Workflow types.",
        "agent?.result?.email",
        "export {}",
      ].join("\n"))
      const program = ts.createProgram([entry, declaration], {
        allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext,
        noEmit: true, noUncheckedIndexedAccess: true, skipLibCheck: false, strict: true, target: ts.ScriptTarget.ESNext,
        paths: {
          "vite-hub/workflow": [resolve(import.meta.dirname, "../../vite-hub/src/workflow.ts")],
        },
      })
      expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("declares each Workflow", () => {
    expect(createWorkflowTypes("/app/.vitehub/workflow.d.ts", [
      { handler: "/app/server/workflows/onboard-user/index.ts", name: "onboard-user" },
      { handler: "/app/server/workflows/cleanup.ts", name: "cleanup" },
      { handler: "/app/server/workflows/digest", name: "digest" },
    ], "vite-hub/workflow")).toBe([
      "import \"vite-hub/workflow\"",
      "declare module \"vite-hub/workflow\" {",
      "  interface WorkflowRegistry {",
      "    \"onboard-user\": typeof import(\"../server/workflows/onboard-user/index.ts\") extends { default: infer TDefault } ? TDefault : unknown",
      "    \"cleanup\": typeof import(\"../server/workflows/cleanup.ts\") extends { default: infer TDefault } ? TDefault : unknown",
      "    \"digest\": import(\"vite-hub/workflow\").WorkflowDefinition<unknown>",
      "  }",
      "}",
      "",
    ].join("\n"))
  })
})
