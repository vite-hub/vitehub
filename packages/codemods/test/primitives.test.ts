import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, describe, expect, it } from "vitest"

import { runCodemod } from "../src/index.ts"
import { planRenames } from "../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"
import type { RenameRow } from "@vite-hub/internal/renames"

const scratch = fileURLToPath(new URL("../.tmp/primitives-test/", import.meta.url))

afterAll(() => rm(scratch, { recursive: true, force: true }))

async function createApp(files: Record<string, string>) {
  await mkdir(scratch, { recursive: true })
  const cwd = await mkdtemp(join(scratch, "app-"))
  for (const [file, code] of Object.entries({ "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.9.0" } }), ...files })) {
    const path = join(cwd, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, code)
  }
  return cwd
}

const workflow = [
  "import { defineWorkflow as define, startWorkflow } from \"vite-hub/workflow\"",
  "export const wait = (step) => step.sleep(\"local\", 1000)",
  "export const ignore = (define) => define({ run(event, step) { step.sleep(\"other\", 1000) } })",
  "export default define({",
  "  handler: oldHandler,",
  "  async run(event, workflowStep) {",
  "    await workflowStep.sleep(\"cool down\", 1000)",
  "    await workflowStep.sleep('later', 90000)",
  "    await workflowStep.sleep(\"fine\", \"1s\")",
  "    await workflowStep.sleep(\"dynamic\", event.payload.ms)",
  "    await workflowStep.do(\"send\", { timeout: 30000 }, async () => 1)",
  "    await workflowStep.waitForEvent(\"approval\", { timeout: 5000 })",
  "    const unrelated = (workflowStep) => workflowStep.sleep(\"shadow\", 1000)",
  "  },",
  "})",
  "",
].join("\n")

describe("primitives", () => {
  it("turns the number durations of the Workflow table into strings", async () => {
    const cwd = await createApp({ "server/workflows/a/index.ts": workflow, "server/other.ts": "export const wait = (step: { sleep: (a: string, b: number) => void }) => step.sleep(\"x\", 1000)\n" })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const edit = run.result.edits.find(entry => entry.path === "server/workflows/a/index.ts")
    expect(edit?.after).toContain("workflowStep.sleep(\"cool down\", \"1s\")")
    expect(edit?.after).toContain("workflowStep.sleep('later', \"90s\")")
    expect(edit?.after).toContain("workflowStep.sleep(\"dynamic\", event.payload.ms)")
    expect(edit?.after).toContain("step.sleep(\"local\", 1000)")
    expect(edit?.after).toContain("step.sleep(\"other\", 1000)")
    expect(edit?.after).toContain("workflowStep.sleep(\"shadow\", 1000)")
    expect(edit?.after).toContain("{ timeout: \"30s\" }")
    expect(edit?.after).toContain("{ timeout: \"5s\" }")
    expect(run.result.edits).toHaveLength(1)
  })

  it("lists the removed names that it cannot rewrite", async () => {
    const cwd = await createApp({ "server/workflows/a/index.ts": workflow })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`startWorkflow` no longer exists")
    expect(messages).toContain("`defineWorkflow()` no longer reads `handler`")
  })

  it("lists renamed result fields without rewriting them", async () => {
    const cwd = await createApp({
      "server/api/runs.ts": [
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const list = async () => {",
        "  const [error, page] = await useWorkflow(\"a\").list()",
        "  const unrelated = (page) => page.runs",
        "  return page?.runs",
        "}",
        "export const local = async (useWorkflow) => {",
        "  const [error, page] = await useWorkflow(\"a\").list()",
        "  return page.runs",
        "}",
        "export const read = async (id: string) => {",
        "  const [error, run] = await useWorkflow(\"a\").get(id)",
        "  return [run?.provider, run?.status, page.items]",
        "}",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps.map(followUp => followUp.message)).toEqual([
      "The result of `useWorkflow()` no longer has `runs`. Read `items` instead.",
      "The result of `useWorkflow()` no longer has `provider`. Read `driver` instead.",
    ])
  })

  it("reports the Browser table", async () => {
    const cwd = await createApp({
      "server/browsers/page.ts": [
        "import { defineBrowser, runBrowserAction } from \"vite-hub/browser\"",
        "export default defineBrowser({ handler: async (input, { browser }) => browser.run(\"pdf\", input) })",
        "export const old = () => runBrowserAction(\"pdf\", \"https://example.com\")",
        "",
      ].join("\n"),
      "server/browsers/alias.ts": "import { defineBrowser } from \"vite-hub/browser\"\nexport default defineBrowser({ async handler(input, context) { return await context.browser.run(\"pdf\", input) } })\n",
      "server/api/unrelated.ts": "import { useBrowser } from \"vite-hub/browser\"\nexport const go = (browser: { run(): void }) => browser.run()\nexport const shot = () => useBrowser().pdf(\"https://example.com\")\n",
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`runBrowserAction` no longer exists in `vite-hub/browser`")
    expect(run.result.followUps.filter(followUp => followUp.message.includes("`browser.run()` no longer exists in `vite-hub/browser`")).map(followUp => followUp.file).sort()).toEqual(["server/browsers/alias.ts", "server/browsers/page.ts"])
  })

  it("renames the Blob error codes and lists the codes that split", () => {
    const code = [
      "export function status(error: { code: string }) {",
      "  if (error.code === \"BLOB_R0027\") return 404",
      "  if (error.code === \"BLOB_PUT_CONDITION_UNSUPPORTED\") return 501",
      "  if (error.code === \"BLOB_R0034\") return 400",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/status.ts", code, renames)
    expect(planned?.after).toContain("error.code === \"BLOB_STORE_NOT_FOUND\"")
    expect(planned?.after).toContain("error.code === \"BLOB_OPERATION_UNSUPPORTED\"")
    expect(planned?.after).toContain("error.code === \"BLOB_R0034\"")
    expect(planned?.followUps).toEqual([{ line: 4, message: expect.stringContaining("`BLOB_PATHNAME_INVALID`, `BLOB_LIST_LIMIT_INVALID`") }])
  })

  it("renames the Rate Limit error codes", () => {
    const code = [
      "import { checkRateLimit } from \"vite-hub/rate-limit\"",
      "export async function limited(request: Request) {",
      "  const [error] = await checkRateLimit(request, \"api\", { key: \"a\", limit: 1, window: \"1m\" })",
      "  return error?.code === \"RATE_LIMIT_R0009\" || error?.code === \"RATE_LIMIT_R0013\"",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/limited.ts", code, renames)
    expect(planned?.after).toContain("error?.code === \"RATE_LIMIT_UNAVAILABLE\" || error?.code === \"RATE_LIMIT_UNAVAILABLE\"")
    expect(planned?.followUps).toEqual([])
  })

  it("renames the Blob put option and lists the renamed result fields", () => {
    const code = [
      "import { blob } from \"vite-hub/blob\"",
      "export async function save() {",
      "  const [error, object] = await blob.put(\"a.txt\", \"a\", { customMetadata: { a: \"b\" } })",
      "  const [listError, page] = await blob.list()",
      "  return [object?.httpEtag, page?.blobs]",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/save.ts", code, renames)
    expect(planned?.after).toContain("{ metadata: { a: \"b\" } }")
    expect(planned?.followUps.map(followUp => followUp.message)).toEqual([
      "The result of `blob()` no longer has `httpEtag`. Read `etag` instead.",
      "The result of `blob()` no longer has `blobs`. Read `items` instead.",
    ])
  })

  it("lists the media helpers that left the Blob root and accepts the media subpath", () => {
    const code = [
      "import { blob, responsiveImage } from \"vite-hub/blob\"",
      "import { parseImageVariant } from \"vite-hub/blob/media\"",
      "export const sources = [blob, responsiveImage, parseImageVariant]",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/media.ts", code, renames)
    expect(planned?.followUps).toEqual([{ line: 1, message: expect.stringContaining("`responsiveImage` no longer exists in `vite-hub/blob`. Import it from `vite-hub/blob/media`.") }])
  })

  it("applies the Sandbox table", async () => {
    const cwd = await createApp({
      "server/api/build.ts": [
        "import { resolveSandbox, useSandbox } from \"vite-hub/sandbox\"",
        "export const old = () => resolveSandbox({ runtime: \"vercel\" }, {})",
        "export const run = () => useSandbox().exec(\"ls\")",
        "export const wait = (sandbox: ReturnType<typeof useSandbox>) => sandbox.exec(\"ls\", [], { timeout: 5000 })",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits[0]?.after).toContain("{ timeout: \"5s\" }")
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`resolveSandbox` no longer exists in `vite-hub/sandbox`")
  })

  it("applies the Email table", async () => {
    const cwd = await createApp({
      "server/api/outbox.ts": [
        "import { emailOutboxRuntimeId } from \"vite-hub/email\"",
        "import { listEmailOutbox } from \"@vite-hub/email/runtime/console\"",
        "export const captured = () => listEmailOutbox(emailOutboxRuntimeId)",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`emailOutboxRuntimeId` no longer exists in `vite-hub/email`. Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`")
  })

  it("applies the Shell table", async () => {
    const cwd = await createApp({
      "server/api/search.ts": [
        "import { createShellRuntime } from \"vite-hub/shell\"",
        "export const shell = (driver) => createShellRuntime({ driver })",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`createShellRuntime` no longer exists in `vite-hub/shell`")
    expect(messages).toContain("`dispose()` is `close()`")
  })

  it("reports the removed Workspace source namespace", async () => {
    const cwd = await createApp({
      "server/workspaces/docs.ts": "import { source } from \"vite-hub/workspace\"\nexport const docs = source.github({ repo: \"acme/docs\" })\n",
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`source` no longer exists in `vite-hub/workspace`")
    expect(messages).toContain("`github(options)`")
  })

  it("renames abortSignal to signal on Workspace calls", () => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const [, session] = await workspace.startSession({ abortSignal })",
      "await session.exec(\"ls\", [], { abortSignal: controller.signal })",
      "async function deploy(session, workspace) {",
      "  await workspace.startSession({ abortSignal })",
      "  await session.exec(\"ls\", [], { abortSignal })",
      "}",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const [, session] = await workspace.startSession({ signal: abortSignal })",
      "await session.exec(\"ls\", [], { signal: controller.signal })",
      "async function deploy(session, workspace) {",
      "  await workspace.startSession({ abortSignal })",
      "  await session.exec(\"ls\", [], { abortSignal })",
      "}",
      "",
    ].join("\n"))
  })

  it("renames the movePath and copyPath tool opt-outs", () => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const tools = workspace.tools.write({ writeFile: true, copyPath: false, movePath: false })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const tools = workspace.tools.write({ writeFile: true, copyFile: false, rename: false })",
      "",
    ].join("\n"))
  })

  it("applies the Schedule table", async () => {
    const cwd = await createApp({
      "server/api/report.ts": [
        "import { runSchedule } from \"vite-hub/schedule\"",
        "export const run = () => runSchedule(\"report\")",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`runSchedule` no longer exists in `vite-hub/schedule`")
  })

  it("renames handler and the removed context fields of the Schedule table", () => {
    const code = [
      "import { defineSchedule } from \"vite-hub/schedule\"",
      "export const a = defineSchedule({ cron: \"0 0 * * *\", async handler(context) { send(context.idempotencyKey, context.runId, context.scheduledAt, context.target) } })",
      "export const b = defineSchedule({ handler: ({ idempotencyKey, attemptId: attempt }) => idempotencyKey })",
      "export const c = (context) => context.runId",
      "",
    ].join("\n")
    const result = planRenames("a.ts", code, renames)
    expect(result?.after).toBe([
      "import { defineSchedule } from \"vite-hub/schedule\"",
      "export const a = defineSchedule({ cron: \"0 0 * * *\", async run(context) { send(context.idempotencyKey, context.id, context.scheduledAt, context.target) } })",
      "export const b = defineSchedule({ run: ({ idempotencyKey, attemptId: attempt }) => idempotencyKey })",
      "export const c = (context) => context.runId",
      "",
    ].join("\n"))
    const idempotencyKey = "The context of `defineSchedule({ run })` no longer has `idempotencyKey`. To keep the same dedupe key, build it from the Schedule name and `scheduledAt`, such as `` `schedule:report:${scheduledAt.toISOString()}` ``. `id` is the run ID, and each manual run gets a new one."
    expect(result?.followUps.map(followUp => followUp.message)).toEqual([
      idempotencyKey,
      "The context of `defineSchedule({ run })` no longer has `target`. Use the Schedule name, the file name under `server/schedules/`.",
      idempotencyKey,
      "The context of `defineSchedule({ run })` no longer has `attemptId`. Read `id` for the run and `attempt` for the attempt number, which starts at `1`.",
    ])
  })

  it("does nothing for an app that is already current", async () => {
    const cwd = await createApp({ "server/a.ts": "import { useWorkflow } from \"vite-hub/workflow\"\nexport const start = () => useWorkflow(\"a\").start({})\n" })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([])
  })

  it("renames the session file methods of the Sandbox table", () => {
    const code = [
      "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
      "const session = { files: { async read(path) { return null }, write: async () => {}, remove, exists: async () => true } }",
      "await open.files.move(\"a\", \"b\")",
      "await open.other.read(\"a\")",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
      "const session = { files: { async readFile(path) { return null }, writeFile: async () => {}, rm: remove, exists: async () => true } }",
      "await open.files.rename(\"a\", \"b\")",
      "await open.other.read(\"a\")",
      "",
    ].join("\n"))
  })

  it("renames options and rewrites option durations of other tables", () => {
    const rows: RenameRow[] = [
      { kind: "renamed-option", module: "queue", call: "defineQueue", from: "handler", to: "run" },
      { kind: "number-duration", module: "queue", call: "queue.send", argument: 1, option: "delay", unit: "s" },
    ]
    const code = [
      "import { defineQueue } from \"@vite-hub/queue\"",
      "export default defineQueue({ handler })",
      "export default defineQueue({ handler: async () => {} })",
      "queue.send(body, { delay: 90 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, rows)?.after).toBe([
      "import { defineQueue } from \"@vite-hub/queue\"",
      "export default defineQueue({ run: handler })",
      "export default defineQueue({ run: async () => {} })",
      "queue.send(body, { delay: \"90s\" })",
      "",
    ].join("\n"))
  })

  it("rewrites option durations of an imported function call", () => {
    const rows: RenameRow[] = [
      { kind: "number-duration", module: "database", call: "withIdempotency", argument: 2, option: "ttl", unit: "s" },
    ]
    const code = [
      "import { withIdempotency } from \"vite-hub/database\"",
      "await withIdempotency(key, run, { ttl: 3600 })",
      "await other(key, run, { ttl: 3600 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, rows)?.after).toBe([
      "import { withIdempotency } from \"vite-hub/database\"",
      "await withIdempotency(key, run, { ttl: \"1h\" })",
      "await other(key, run, { ttl: 3600 })",
      "",
    ].join("\n"))
  })

  it("leaves lease calls alone when the receiver is not a ViteHub lease", () => {
    const code = [
      "import { useDatabase } from \"vite-hub/database\"",
      "import { leases } from \"./pool.ts\"",
      "leases.acquire(key, { ttl: 30 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)).toBeUndefined()
  })

  it("rewrites the KV set durations and the list keys field", async () => {
    const cwd = await createApp({
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "export const save = () => kv.set(\"a\", 1, { ttl: 60 })",
        "export const claim = () => kv.setIfAbsent(\"a\", 1, { ttl: 90 })",
        "export const keys = async () => {",
        "  const [error, page] = await kv.list({ prefix: \"a\" })",
        "  return page?.keys",
        "}",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const after = run.result.edits.find(entry => entry.path === "server/api/a.ts")?.after
    expect(after).toContain("kv.set(\"a\", 1, { ttl: \"1m\" })")
    expect(after).toContain("{ ttl: \"90s\" }")
    expect(run.result.followUps.map(followUp => followUp.message)).toEqual(["The result of `kv()` no longer has `keys`. Read `items` instead."])
  })

  it("rewrites the number durations of the KV table", async () => {
    const cwd = await createApp({
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "export const count = () => kv.increment(\"hits\", 60)",
        "export const keep = () => kv.increment(\"hits\", { by: 2 })",
        "export const hold = () => kv.lock(\"job\", { ttl: 30, wait: 5 }).run(() => 1)",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const after = run.result.edits.find(entry => entry.path === "server/api/a.ts")?.after
    expect(after).toContain("kv.increment(\"hits\", { ttl: \"1m\" })")
    expect(after).toContain("kv.increment(\"hits\", { by: 2 })")
    expect(after).toContain("{ ttl: \"30s\", wait: \"5s\" }")
  })
})
