import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type ViteHubCliContext, writeViteHubDevServerFile } from "@vite-hub/internal/cli"
import { consoleBodySha256, createConsoleKeyPair, readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"
import { type AnyOperation, callOperationFromCli, createOperationRegistry, defineOperation, operationExpectedRootsHeader, operationRootHeader, projectRootHash } from "@vite-hub/internal/operations"

import { runViteHubCli } from "../src/index.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

const cliPrivateKey = (await createConsoleKeyPair()).privateKey

const list = defineOperation({
  cli: { positional: ["team"] },
  description: "List the reports of a team.",
  input: v.strictObject({ dryRun: v.optional(v.boolean()), limit: v.optional(v.number()), tags: v.optional(v.array(v.string())), team: v.string() }),
  kind: "read",
  mcp: { catalog: true },
  name: "reports.list",
  run: ({ limit, team }) => ({ limit: limit ?? null, team }),
  section: "reports",
})

const remove = defineOperation({
  cli: { positional: ["id"] },
  description: "Delete one report.",
  input: v.strictObject({ dryRun: v.optional(v.boolean()), id: v.string() }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "reports.delete",
  readOnlyWhen: input => input.dryRun === true,
  report: ({ id }) => `Deleted report ${id}.`,
  run: ({ id }) => ({ id }),
  section: "reports",
})

const rich = defineOperation({
  description: "Take every kind of flag.",
  input: v.strictObject({
    body: v.optional(v.unknown()),
    count: v.optional(v.union([v.number(), v.null()])),
    items: v.optional(v.array(v.strictObject({ id: v.string() }))),
    label: v.optional(v.nullable(v.string())),
    limit: v.optional(v.pipe(v.number(), v.integer())),
    mixed: v.optional(v.union([v.string(), v.number()])),
    scores: v.optional(v.array(v.number())),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "reports.rich",
  run: input => input,
  section: "reports",
})

const failing = defineOperation({
  description: "Always fails.",
  input: v.strictObject({}),
  kind: "write",
  mcp: { catalog: true },
  name: "reports.fail",
  report: () => "Wrote the report.",
  run: () => {
    throw Object.assign(new Error("No report exists."), { code: "REPORTS_R0001", fix: "Create a report first.", status: 404 })
  },
  section: "reports",
})

const digest = defineOperation({
  cli: { default: true },
  description: "Read the digest.",
  input: v.strictObject({ window: v.optional(v.string()) }),
  kind: "read",
  mcp: { catalog: true },
  name: "digest.get",
  run: ({ window }) => ({ window: window ?? "day" }),
  section: "digest",
})

const trigger = defineOperation({
  cli: { positional: ["name"] },
  description: "Run a trigger now.",
  input: v.strictObject({ name: v.string() }),
  kind: "write",
  mcp: { catalog: true },
  name: "triggers.run",
  report: ({ run }) => `Ran the trigger ${run.name}.`,
  run: ({ name }) => ({ run: { id: "r1", name } }),
  section: "triggers",
})

const cleanup: string[] = []

afterEach(async () => {
  for (const dir of cleanup.splice(0)) await rm(dir, { force: true, recursive: true })
})

function stream() {
  let value = ""
  return { output: () => value, write: (chunk: string | Uint8Array) => { value += String(chunk); return true } }
}

const operationList = [list, remove, failing, rich, digest]

function server(origin = "http://localhost:5173", headers: Record<string, string> = {}, operations: readonly AnyOperation[] = operationList) {
  const registry = createOperationRegistry([{ operations }])
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(url, init?.body)
    expect(String(url)).toBe(`${origin}/_vitehub/rpc/${operation}`)
    expect(new Headers(init?.headers).get("x-vitehub-console")).toBe("1")
    expect(new Headers(init?.headers).get("x-vitehub-surface")).toBe("cli")
    const result = await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "http" })
    return operationRpcResponse(url, result, { headers })
  })
}

async function run(args: string[], options: { cwd?: string, env?: NodeJS.ProcessEnv, fetch?: ReturnType<typeof server>, operations?: unknown[], root?: string } = {}) {
  const stdout = stream()
  const stderr = stream()
  const fetch = options.fetch ?? server()
  const plugin = { name: "fixture", vitehub: { operations: [{ export: "ops", load: async () => options.operations ?? operationList, module: "fixture/operations" }] } }
  const root = options.root ?? "/app"
  const env = { XDG_CONFIG_HOME: join(tmpdir(), "vitehub-cli-ops-no-login"), ...options.env ?? { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" } }
  const code = await runViteHubCli({ args, cwd: options.cwd ?? root, env, fetch: fetch as unknown as typeof globalThis.fetch, loadConfig: async () => ({ plugins: [plugin], root }), loadNuxtViteConfig: async () => undefined, stderr, stdout })
  return { code, fetch, stderr: stderr.output(), stdout: stdout.output() }
}

async function project() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-cli-ops-"))
  cleanup.push(root)
  return root
}

describe("generated operation commands", () => {
  it.each([
    [["--url", "https://app.example.com", "reports", "list", "acme"]],
    [["--url=https://app.example.com", "--team", "beta", "reports", "list", "--team", "acme"]],
    [["reports", "--url", "https://app.example.com", "list", "acme"]],
    [["reports", "list", "--url=https://app.example.com", "acme"]],
    [["reports", "list", "acme", "--url", "https://app.example.com"]],
  ])("takes --url in any position: %j", async (args) => {
    const fetch = server("https://app.example.com")
    const result = await run(args, { fetch })
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(operationRpcRequest(fetch.mock.calls[0]![0], fetch.mock.calls[0]![1]!.body)).toEqual({ input: { team: "acme" }, operation: "reports.list" })
  })

  it("leaves URL-shaped positionals after the argument terminator", async () => {
    const fetch = server("https://app.example.com")
    const result = await run(["reports", "--url=https://app.example.com", "list", "--", "--url=https://example.test"], { fetch })
    expect(result.code).toBe(0)
    expect(operationRpcRequest(fetch.mock.calls[0]![0], fetch.mock.calls[0]![1]!.body)).toEqual({ input: { team: "--url=https://example.test" }, operation: "reports.list" })
  })

  it("preserves a URL between a bare boolean option and a positional false", async () => {
    const fetch = server("https://app.example.com")
    const result = await run(["reports", "list", "--dry-run", "--url", "https://app.example.com", "false"], { fetch })
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(operationRpcRequest(fetch.mock.calls[0]![0], fetch.mock.calls[0]![1]!.body)).toEqual({ input: { dryRun: true, team: "false" }, operation: "reports.list" })
  })

  it("skips the default CLI deadline for a long-running operation", async () => {
    const slow = defineOperation({ cli: { positional: ["name"] }, longRunning: true, description: "Run a job.", input: v.strictObject({ name: v.string() }), kind: "write", mcp: { catalog: true }, name: "jobs.run", report: ({ name }) => `Ran the job ${name}.`, run: ({ name }) => ({ name }), section: "jobs" })
    const timeout = vi.spyOn(AbortSignal, "timeout")
    try {
      expect((await run(["jobs", "run", "nightly"], { operations: [slow], fetch: server(undefined, {}, [slow]) })).code).toBe(0)
      expect(timeout).not.toHaveBeenCalled()
      expect((await run(["jobs", "run", "nightly", "--timeout", "500"], { operations: [slow], fetch: server(undefined, {}, [slow]) })).code).toBe(0)
      expect(timeout).toHaveBeenCalledWith(500)
      timeout.mockClear()
      expect((await run(["reports", "list", "acme"])).code).toBe(0)
      expect(timeout).toHaveBeenCalledWith(30_000)
      expect((await run(["jobs", "run", "--help"], { operations: [slow] })).stdout).toContain("No default CLI deadline; transport and host limits still apply.")
    }
    finally {
      timeout.mockRestore()
    }
  })

  it.each([
    { code: "WHOCALLS_UNKNOWN_OPERATION", retry: true, status: 404 },
    { code: "CONSOLE_ACCESS_DENIED", retry: false, status: 403 },
    { code: "CONSOLE_JOURNAL_FAILED", retry: false, status: 500 },
  ])("handles $code from agent usage on a remote app", async ({ code, retry, status }) => {
    const url = "https://app.example.test"
    const usage = defineOperation({
      cli: { command: ["agent", "usage"] },
      description: "Read Agent usage.",
      input: v.strictObject({ search: v.string() }),
      kind: "read",
      mcp: { catalog: true },
      name: "invocations.usage",
      run: input => input,
      section: "usage",
    })
    const fetch = vi.fn(async (rpcUrl: string | URL | Request, init?: RequestInit) => {
      const { input, operation } = operationRpcRequest(rpcUrl, init?.body)
      return operation === "invocations.usage"
        ? operationRpcResponse(rpcUrl, { failure: { code, why: code, status }, ok: false }, { status })
        : operationRpcResponse(rpcUrl, { ok: true, output: input })
    })
    const result = await run(["agent", "usage", "--url", url, "--search", "Über 100%_"], { fetch, operations: [usage] })
    expect(result.code).toBe(retry ? 0 : 1)
    expect(fetch.mock.calls.map(([rpcUrl, init]) => operationRpcRequest(rpcUrl, init?.body))).toEqual(
      (retry ? ["invocations.usage", "usage.get"] : ["invocations.usage"]).map(operation => ({ input: { search: "Über 100%_" }, operation })),
    )
    if (retry) expect(JSON.parse(result.stdout)).toEqual({ search: "Über 100%_" })
    else expect(result.stderr).toContain(code)
  })

  it.each(["", "hello", "hello\n", "héllo 🌍\r\nworld"])("writes formatted file content verbatim: %j", async (content) => {
    const show = defineOperation({
      cli: { format: (output: { content: string }) => output.content },
      description: "Read a file for redirection.",
      input: v.strictObject({}),
      kind: "read",
      mcp: { catalog: true },
      name: "workspace.get",
      run: () => ({ content }),
      section: "workspaces",
    })
    const options = { fetch: server("http://localhost:5173", {}, [show]), operations: [show] }

    const result = await run(["workspace", "get"], options)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(content)
    expect(result.stderr).toBe("")

    const json = await run(["workspace", "get", "--json"], options)
    expect(json.code).toBe(0)
    expect(JSON.parse(json.stdout)).toEqual({ content })
    expect(json.stdout.endsWith("\n")).toBe(true)
  })

  it("turns a contributed operation into a command with a positional and typed flags", async () => {
    const result = await run(["reports", "list", "acme", "--limit", "5", "--tags", "a,b", "--tags", "c"])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ limit: 5, team: "acme" })
    expect(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { limit: 5, tags: ["a", "b", "c"], team: "acme" }, operation: "reports.list" })
  })

  describe("an input named url", () => {
    const submit = defineOperation({ description: "Submit a site.", input: v.strictObject({ url: v.string() }), kind: "write", mcp: { catalog: true }, name: "scans.submit", report: ({ url }) => `Submitted ${url}.`, run: ({ url }) => ({ url }), section: "scans" })
    const fetchPage = defineOperation({ cli: { positional: ["url"] }, description: "Fetch a page.", input: v.strictObject({ url: v.string() }), kind: "read", mcp: { catalog: true }, name: "pages.fetch", run: ({ url }) => ({ url }), section: "pages" })

    it("takes --url after the command name as the input", async () => {
      const result = await run(["scans", "submit", "--url", "https://site.example"], { fetch: server("http://localhost:5173", {}, [submit]), operations: [submit] })
      expect(result.code, result.stderr).toBe(0)
      expect(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { url: "https://site.example" }, operation: "scans.submit" })
    })

    it("shows where to put the app address for a url input flag", async () => {
      const help = (await run(["scans", "submit", "--help"], { operations: [submit] })).stdout
      expect(help).toContain("Usage: vitehub [--url <origin>] scans submit --url <value>")
      expect(help).toContain("Put --url <origin> before the command name")
    })

    it("accepts repeated --url input flags for a list", async () => {
      const batch = defineOperation({ description: "Submit sites.", input: v.strictObject({ url: v.array(v.string()) }), kind: "write", mcp: { catalog: true }, name: "scans.batch", report: ({ url }) => `Submitted ${url.length} sites.`, run: input => input, section: "scans" })
      const result = await run(["--url", "https://app.example.com", "scans", "batch", "--url", "https://one.example", "--url", "https://two.example"], { fetch: server("https://app.example.com", {}, [batch]), operations: [batch] })
      expect(result.code, result.stderr).toBe(0)
      expect(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { url: ["https://one.example", "https://two.example"] }, operation: "scans.batch" })
    })

    it.each([
      [["--url", "https://app.example.com", "scans", "submit", "--url", "https://site.example"]],
      [["scans", "--url=https://app.example.com", "submit", "--url=https://site.example"]],
    ])("takes --url before the command name as the app address: %j", async (args) => {
      const result = await run(args, { fetch: server("https://app.example.com", {}, [submit]), operations: [submit] })
      expect(result.code, result.stderr).toBe(0)
      expect(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { url: "https://site.example" }, operation: "scans.submit" })
    })

    it.each([
      [["--url", "https://app.example.com", "pages", "fetch", "https://example.com/a"]],
      [["pages", "fetch", "https://example.com/a", "--url", "https://app.example.com"]],
      [["pages", "fetch", "--input", '{"url":"https://example.com/a"}', "--url", "https://app.example.com"]],
    ])("takes --url as the app address when the input is positional: %j", async (args) => {
      const result = await run(args, { fetch: server("https://app.example.com", {}, [fetchPage]), operations: [fetchPage] })
      expect(result.code, result.stderr).toBe(0)
      expect(result.fetch).toHaveBeenCalledTimes(1)
      expect(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { url: "https://example.com/a" }, operation: "pages.fetch" })
    })

    it("shows --url as an app option after a positional url", async () => {
      const help = (await run(["pages", "fetch", "--help"], { operations: [fetchPage] })).stdout
      expect(help).toContain("Usage: vitehub pages fetch <url> [--input <json|@file>] [--json] [--url <origin>]")
      expect(help).not.toContain("Put --url <origin> before the command name")
    })

    it.each([
      [["scans", "submit", "--url", "https://app.example.com", "--url", "https://site.example"]],
      [["scans", "submit", "--url", "https://app.example.com", "--input", "{\"url\":\"https://site.example\"}"]],
      [["scans", "submit", "--input", "{\"url\":\"https://site.example\"}", "--url", "https://app.example.com"]],
    ])("rejects a second url after the command name: %j", async (args) => {
      const result = await run(args, { operations: [submit, fetchPage] })
      expect(result.code).toBe(1)
      expect(result.fetch).not.toHaveBeenCalled()
      expect(result.stderr).toContain("--url after the command name is the url input")
      expect(result.stderr).toContain(`vitehub --url <origin> ${args[0]} ${args[1]}`)
    })
  })

  it("preserves a named team input on a generated command", async () => {
    const result = await run(["reports", "list", "--team", "acme"])
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ limit: null, team: "acme" })
  })

  it("leaves out a leading optional positional when the arguments fill only the required ones", async () => {
    const deliveries = defineOperation({ cli: { positional: ["agent", "channel"] }, description: "List the deliveries.", input: v.strictObject({ agent: v.optional(v.string()), channel: v.string() }), kind: "read", mcp: { catalog: true }, name: "channels.deliveries", run: input => input, section: "channels" })
    const operations = [deliveries]
    const options = { fetch: server("http://localhost:5173", {}, operations), operations }

    const alone = await run(["channels", "deliveries", "builds"], options)
    expect(alone.code).toBe(0)
    expect(operationRpcRequest(alone.fetch.mock.calls[0]![0], alone.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { channel: "builds" }, operation: "channels.deliveries" })
    const both = await run(["channels", "deliveries", "support", "slack"], options)
    expect(operationRpcRequest(both.fetch.mock.calls.at(-1)![0], both.fetch.mock.calls.at(-1)![1]!.body)).toEqual({ input: { agent: "support", channel: "slack" }, operation: "channels.deliveries" })
    for (const args of [["support", "--channel", "portal"], ["--channel=portal", "support"], ["support", "slack", "--channel", "portal"], ["support", "--input", '{"channel":"portal"}']]) {
      const mixed = await run(["channels", "deliveries", ...args], options)
      expect(mixed.code).toBe(0)
      expect(operationRpcRequest(mixed.fetch.mock.calls.at(-1)![0], mixed.fetch.mock.calls.at(-1)![1]!.body)).toEqual({ input: { agent: "support", channel: "portal" }, operation: "channels.deliveries" })
    }
    const extra = await run(["channels", "deliveries", "support", "slack", "more"], options)
    expect(extra.code).toBe(1)
    expect(extra.stderr).toContain('Unexpected argument "more".')
    expect((await run(["channels", "deliveries", "--help"], options)).stdout).toContain("Usage: vitehub channels deliveries [agent] <channel>")
  })

  it("lists the command in the namespace help and prints usage from the schema", async () => {
    expect((await run(["reports"])).stdout).toContain("list")
    const help = await run(["reports", "list", "--help"])
    expect(help.stdout).toContain("Usage: vitehub reports list <team> [--dry-run] [--limit <value>] [--tags <value>] [--input <json|@file>] [--json] [--url <origin>]")
    expect(help.stdout).toContain("List the reports of a team.")
    expect(help.fetch).not.toHaveBeenCalled()
  })

  it("groups commands with a space under one feature", async () => {
    const jobsList = defineOperation({ cli: { command: ["work", "jobs", "list"] }, description: "List the jobs.", input: v.strictObject({ state: v.optional(v.string()) }), kind: "read", mcp: { catalog: true }, name: "work.jobs-list", run: ({ state }) => ({ jobs: [], state: state ?? null }), section: "work" })
    const jobsClear = defineOperation({ cli: { command: ["work", "jobs", "clear"] }, description: "Remove the jobs.", input: v.strictObject({}), kind: "destructive", mcp: { catalog: true }, name: "work.jobs-clear", report: ({ cleared }) => `Removed ${cleared} jobs.`, run: () => ({ cleared: 2 }), section: "work" })
    const operations = [jobsList, jobsClear]
    const options = { fetch: server("http://localhost:5173", {}, operations), operations }

    const listed = await run(["work", "jobs", "list", "--state", "dead"], options)
    expect(listed.code).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual({ jobs: [], state: "dead" })
    expect(operationRpcRequest(listed.fetch.mock.calls[0]![0], listed.fetch.mock.calls[0]![1]!.body)).toEqual({ input: { state: "dead" }, operation: "work.jobs-list" })

    const remote = await run(["work", "--url=http://localhost:5173", "jobs", "--url", "https://app.example.com", "list", "--state", "dead"], { fetch: server("https://app.example.com", {}, operations), operations })
    expect(remote.code).toBe(0)
    expect(JSON.parse(remote.stdout)).toEqual({ jobs: [], state: "dead" })

    expect((await run(["work"], options)).stdout).toContain("jobs")
    const help = await run(["work", "jobs", "--help"], options)
    expect(help.stdout).toContain("Usage: vitehub work jobs <clear|list> [args...]")
    expect(help.stdout).toContain("Remove the jobs.")
    expect((await run(["work", "jobs", "list", "--help"], options)).stdout).toContain("Usage: vitehub work jobs list [--state <value>]")
    const unknown = await run(["work", "jobs", "drop"], options)
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("Unknown ViteHub CLI command: work jobs drop")
    expect((await run(["work", "jobs"], options)).code).toBe(1)

    const refused = await run(["work", "jobs", "clear"], { ...options, fetch: server("http://localhost:5173", {}, operations) })
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain("CLI_R0004")
    expect(refused.fetch).not.toHaveBeenCalled()
    const cleared = await run(["work", "jobs", "clear", "--yes"], options)
    expect(JSON.parse(cleared.stdout)).toEqual({ cleared: 2 })
  })

  it("runs the default command of a namespace when none is named", async () => {
    const bare = await run(["digest"])
    expect(bare.code).toBe(0)
    expect(JSON.parse(bare.stdout)).toEqual({ window: "day" })
    const flagged = await run(["digest", "--window", "week", "--json"])
    expect(JSON.parse(flagged.stdout)).toEqual({ window: "week" })
    expect((await run(["digest", "get", "--window", "week"])).code).toBe(0)
    const help = await run(["digest", "--help"])
    expect(help.stdout).toContain("get")
    expect(help.fetch).not.toHaveBeenCalled()
  })

  it("needs --yes for a destructive operation without a terminal, and no --yes for a dry run", async () => {
    const refused = await run(["reports", "delete", "r1"])
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain("CLI_R0004")
    expect(refused.stderr).toContain("Fix: Run it again with --yes")
    expect(refused.fetch).not.toHaveBeenCalled()
    const confirmed = await run(["reports", "delete", "r1", "--yes"])
    expect(confirmed.code).toBe(0)
    expect(new Headers(confirmed.fetch.mock.calls[0]![1]!.headers).get("x-vitehub-confirmation")).toBe("confirmed")
    const dryRun = await run(["reports", "delete", "r1", "--dry-run"])
    expect(dryRun.code).toBe(0)
    expect(new Headers(dryRun.fetch.mock.calls[0]![1]!.headers).get("x-vitehub-confirmation")).toBe("required")
    expect(operationRpcRequest(dryRun.fetch.mock.calls[0]![0], dryRun.fetch.mock.calls[0]![1]!.body).input).toEqual({ dryRun: true, id: "r1" })
  })

  it("reports missing nested input before calling readOnlyWhen", async () => {
    const readOnlyWhen = vi.fn((input: { options: { dryRun: boolean } }) => input.options.dryRun)
    const operation = defineOperation({ description: "Validate nested input.", kind: "destructive", mcp: { catalog: true }, section: "reports", name: "reports.nested", input: v.object({ options: v.object({ dryRun: v.boolean() }) }), readOnlyWhen, report: () => "Validated the input.", run: input => input })
    const result = await run(["reports", "nested", "--json"], { operations: [operation] })
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout).error.code).toBe("WHOCALLS_INVALID_INPUT")
    expect(readOnlyWhen).not.toHaveBeenCalled()
    expect(result.fetch).not.toHaveBeenCalled()
  })

  it("uses defaults and transforms for confirmation without transforming the request twice", async () => {
    const operation = defineOperation({
      description: "Normalize input before confirmation.",
      kind: "destructive",
      mcp: { catalog: true },
      section: "reports",
      name: "reports.normalized",
      input: v.object({ options: v.optional(v.object({ dryRun: v.pipe(v.boolean(), v.transform(value => !value)) }), { dryRun: false }) }),
      readOnlyWhen: input => input.options.dryRun,
      report: () => "Normalized the input.",
      run: input => input,
    })
    const fetch = server("http://localhost:5173", {}, [operation])
    const result = await run(["reports", "normalized"], { operations: [operation], fetch })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ options: { dryRun: true } })
    expect(operationRpcRequest(fetch.mock.calls[0]![0], fetch.mock.calls[0]![1]!.body).input).toEqual({})
  })

  it.each(["inspect", "provision", "seed"])("diagnoses a generated command in the reserved %s namespace", async namespace => {
    const operation = defineOperation({ ...list, name: "reports.custom", cli: { command: [namespace, "custom"] } })
    await expect(run([namespace, "custom"], { operations: [operation] })).rejects.toMatchObject({ code: "INTERNAL_R0020", message: expect.stringContaining("reserved") })
  })

  it("prints the code, message, and fix of a failure, and exits with 1", async () => {
    const result = await run(["reports", "fail"])
    expect(result.code).toBe(1)
    expect(result.stderr).toBe("REPORTS_R0001: No report exists.\nFix: Create a report first.\n")
    const json = await run(["reports", "fail", "--json"])
    expect(JSON.parse(json.stdout)).toEqual({ error: { code: "REPORTS_R0001", fix: "Create a report first.", message: "No report exists." } })
  })

  it("rejects an unknown option before it calls the app", async () => {
    const result = await run(["reports", "list", "acme", "--nope", "1"])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("Unknown option --nope")
    expect(result.fetch).not.toHaveBeenCalled()
  })

  it.each(["fales", "TRUE", "1", ""])("rejects the explicit boolean value %j before dispatch", async value => {
    const result = await run(["reports", "list", "acme", `--dry-run=${value}`, "--json"])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout).error).toMatchObject({ code: "CLI_R0003", message: "--dry-run must be true or false." })
    expect(result.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ["--dry-run", true],
    ["--dry-run=true", true],
    ["--dry-run=false", false],
    ["--no-dry-run", false],
  ] as const)("preserves boolean flag %s", async (flag, expected) => {
    const result = await run(["reports", "list", "acme", flag])
    expect(result.code).toBe(0)
    expect(Reflect.get(Object(operationRpcRequest(result.fetch.mock.calls[0]![0], result.fetch.mock.calls[0]![1]!.body).input), "dryRun")).toBe(expected)
  })

  it("sends the credentials to the deployed app named by --url", async () => {
    const stdout = stream()
    const stderr = stream()
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://app.example.com/_vitehub/rpc/reports.list")
      expect(new Headers(init?.headers).get("x-vitehub-signature")).toContain("key=CI")
      expect(new Headers(init?.headers).has(operationExpectedRootsHeader)).toBe(false)
      return operationRpcResponse(url, { ok: true, output: { deployed: true } })
    })
    const plugin = { name: "fixture", vitehub: { operations: [{ export: "ops", load: async () => [list], module: "fixture/operations" }] } }
    const code = await runViteHubCli({ args: ["reports", "list", "acme", "--url", "https://app.example.com"], cwd: "/app", env: { VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey }, fetch: fetch as unknown as typeof globalThis.fetch, loadConfig: async () => ({ plugins: [plugin], root: "/app" }), loadNuxtViteConfig: async () => undefined, stderr, stdout })
    expect(code).toBe(0)
    expect(JSON.parse(stdout.output())).toEqual({ deployed: true })
  })

  describe("after vitehub login", () => {
    const console = "https://console.example.com"
    const env = { VITEHUB_CONSOLE_TOKEN: "vhk_secret", VITEHUB_CONSOLE_URL: console }
    const app = { createdAt: 0, createdBy: "u1", id: "a1b2c3d4-0", keyVariable: "VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4", label: null, publicKey: "pk", teamId: "t1", url: "https://app.example.com" }

    function consoleServer(apps: object[] = [app]) {
      const registry = createOperationRegistry([{ operations: operationList }])
      return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer vhk_secret")
        if (String(url) === `${console}/api/projects`) return Response.json({ cliForwarding: true, projects: apps })
        const { input, operation } = operationRpcRequest(url, init?.body)
        expect(String(url)).toBe(`${console}/p/a1b2c3d4-0/_vitehub/rpc/${operation}`)
        expect(new Headers(init?.headers).has("x-vitehub-signature")).toBe(false)
        const result = await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "http" })
        return operationRpcResponse(url, result)
      })
    }

    it("sends a call on --url through the Console when the app is linked there", async () => {
      const fetch = consoleServer()
      const read = await run(["reports", "list", "acme", "--url", "https://app.example.com/"], { env, fetch })
      expect(read.code, read.stderr).toBe(0)
      expect(JSON.parse(read.stdout)).toEqual({ limit: null, team: "acme" })
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${console}/api/projects`, `${console}/p/a1b2c3d4-0/_vitehub/rpc/reports.list`])
      expect(fetch.mock.calls[0]?.[1]?.signal).toBe(fetch.mock.calls[1]?.[1]?.signal)

      const removed = await run(["reports", "delete", "r1", "--yes", "--url", "https://app.example.com"], { env, fetch: consoleServer() })
      expect(removed.code, removed.stderr).toBe(0)
      expect(removed.stdout + removed.stderr).not.toContain("vhk_secret")
    })

    it("keeps the Console discovery deadline for a long-running operation", async () => {
      const operations = [{ ...list, longRunning: true }]
      const timeout = vi.spyOn(AbortSignal, "timeout")
      try {
        const args = ["reports", "list", "acme", "--url", app.url]
        const fetch = consoleServer()
        const result = await run(args, { env, fetch, operations })
        expect(result.code, result.stderr).toBe(0)
        expect(timeout.mock.calls).toEqual([[30_000]])
        expect(fetch.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value)
        expect(fetch.mock.calls[1]?.[1]?.signal).not.toBe(fetch.mock.calls[0]?.[1]?.signal)

        timeout.mockClear()
        fetch.mockClear()
        const explicit = await run([...args, "--timeout", "5000"], { env, fetch, operations })
        expect(explicit.code, explicit.stderr).toBe(0)
        expect(timeout.mock.calls).toEqual([[5000]])
        expect(fetch.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value)
        expect(fetch.mock.calls[1]?.[1]?.signal).toBe(fetch.mock.calls[0]?.[1]?.signal)
      }
      finally {
        timeout.mockRestore()
      }
    })

    it("uses the selected Console team for both discovery and dispatch", async () => {
      const fetch = consoleServer([{ ...app, teamId: "t2" }])
      const read = await run(["--team=beta", "reports", "list", "--team", "acme", "--url", app.url], { env, fetch })
      expect(read.code, read.stderr).toBe(0)
      expect(fetch.mock.calls.map(([url, init]) => [String(url), new Headers(init?.headers).get("x-vitehub-team")])).toEqual([
        [`${console}/api/projects`, "beta"],
        [`${console}/p/a1b2c3d4-0/_vitehub/rpc/reports.list`, "beta"],
      ])
      expect(JSON.parse(read.stdout)).toEqual({ limit: null, team: "acme" })
    })

    it("reads the app Console from the config directory when Vite uses a separate root", async () => {
      const cwd = await project()
      const root = join(cwd, "frontend")
      const configHome = join(cwd, "xdg")
      await mkdir(root)
      await mkdir(join(configHome, "vitehub"), { recursive: true })
      await writeFile(join(cwd, "vite.config.ts"), `import { vitehub } from "vite-hub"; export default { root: "frontend", plugins: [vitehub({ console: { url: "${console}" } })] }`)
      await writeFile(join(configHome, "vitehub", "credentials.json"), JSON.stringify({ version: 1, consoles: { [console]: { token: "vhk_secret" }, "https://console.vitehub.dev": { token: "vhk_other" } } }))
      const fetch = consoleServer()
      const read = await run(["reports", "list", "acme", "--url", app.url], { cwd, env: { XDG_CONFIG_HOME: configHome }, fetch, root })
      expect(read.code, read.stderr).toBe(0)
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${console}/api/projects`, `${console}/p/${app.id}/_vitehub/rpc/reports.list`])

      fetch.mockClear()
      const show = {
        name: "show",
        async run(_args: string[], context: ViteHubCliContext) {
          const result = await callOperationFromCli({ consoleRoute: context.consoleRoute, env: context.env, fetch: context.fetch, rootDir: context.rootDir, url: app.url }, "reports.list", { team: "acme" })
          return result.ok ? 0 : 1
        },
      }
      const stderr = stream()
      const code = await runViteHubCli({ args: ["reports", "show"], cwd, env: { XDG_CONFIG_HOME: configHome }, fetch: fetch as unknown as typeof globalThis.fetch, runtimeFeatures: [{ features: [show], name: "reports" }], stderr, stdout: stream() })
      expect(code, stderr.output()).toBe(0)
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${console}/api/projects`, `${console}/p/${app.id}/_vitehub/rpc/reports.list`])
    })

    it("sends a package command on --url through the Console, as kv and blob commands call it", async () => {
      const fetch = consoleServer()
      const stdout = stream()
      const stderr = stream()
      const show = {
        name: "show",
        async run(args: string[], context: ViteHubCliContext) {
          const result = await callOperationFromCli({ consoleRoute: context.consoleRoute, env: context.env, fetch: context.fetch, rootDir: context.rootDir, url: args[1] }, "reports.list", { team: args[0] })
          context.stdout.write(JSON.stringify(result))
          return result.ok ? 0 : 1
        },
      }
      const code = await runViteHubCli({ args: ["reports", "show", "acme", "https://app.example.com"], cwd: "/app", env, fetch: fetch as unknown as typeof globalThis.fetch, runtimeFeatures: [{ features: [show], name: "reports" }], stderr, stdout })
      expect(code, stdout.output() + stderr.output()).toBe(0)
      expect(JSON.parse(stdout.output())).toEqual(expect.objectContaining({ ok: true, output: { limit: null, team: "acme" } }))
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${console}/api/projects`, `${console}/p/a1b2c3d4-0/_vitehub/rpc/reports.list`])
    })

    it("signs remote seed operations directly with the stage private key", async () => {
      const root = await project()
      const { privateKey, publicKey } = await createConsoleKeyPair()
      await writeFile(join(root, ".env.production"), `VITEHUB_CONSOLE_PRIVATE_KEY_CI=${privateKey}\n`)
      const discovery = consoleServer()
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).startsWith(console)) return await discovery(url, init)
        const headers = new Headers(init?.headers)
        const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CI: publicKey })
        if (!(keys instanceof Map)) throw new Error(keys.message)
        expect(headers.has("authorization")).toBe(false)
        await expect(verifyConsoleSignature({ headers, keys, method: "POST", origin: app.url, url: String(url) })).resolves.toMatchObject({
          bodySha256: await consoleBodySha256(String(init?.body)),
          key: "CI",
          ok: true,
        })
        return operationRpcResponse(url, { ok: true, output: null })
      })
      const seeds = ["kv", "blob"].map(name => ({
        files: `server/seed/${name}/`,
        name,
        async run({ url }: { url?: string }, context: ViteHubCliContext) {
          const result = await callOperationFromCli({ consoleRoute: context.consoleRoute, env: context.env, fetch: context.fetch, rootDir: context.rootDir, url }, name === "kv" ? "kv.set" : "blob.put", {})
          return result.ok ? 0 : 1
        },
      }))
      const stderr = stream()
      const code = await runViteHubCli({
        args: ["seed", "kv", "blob", "--remote", "--stage", "production", "--url", app.url],
        cwd: root,
        env,
        fetch: fetch as unknown as typeof globalThis.fetch,
        loadConfig: async () => ({ plugins: [{ vitehub: { cli: { namespaces: [], seeds } } }], root }),
        stderr,
        stdout: stream(),
      })
      expect(discovery).not.toHaveBeenCalled()
      expect(code, stderr.output()).toBe(0)
      expect(fetch.mock.calls.map(([url, init]) => [String(url), operationRpcRequest(url, init?.body).operation])).toEqual([
        [`${app.url}/_vitehub/rpc/kv.set`, "kv.set"],
        [`${app.url}/_vitehub/rpc/blob.put`, "blob.put"],
      ])
    })

    it("calls the app itself when the Console does not have it, or with a private key", async () => {
      const unknown = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url) === `${console}/api/projects`) return Response.json({ cliForwarding: true, projects: [{ ...app, url: "https://other.example.com" }] })
        expect(String(url)).toBe("https://app.example.com/_vitehub/rpc/reports.list")
        expect(new Headers(init?.headers).has("authorization")).toBe(false)
        return Response.json({ failure: { code: "CONSOLE_SIGNATURE_REQUIRED", why: "Sign the request.", status: 401 }, ok: false }, { status: 401 })
      })
      const direct = await run(["reports", "list", "acme", "--url", "https://app.example.com"], { env, fetch: unknown })
      expect(direct.code).toBe(1)
      expect(direct.stderr).toContain("VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>")

      const signed = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe("https://app.example.com/_vitehub/rpc/reports.list")
        expect(new Headers(init?.headers).get("x-vitehub-signature")).toContain("key=CI")
        return operationRpcResponse(url, { ok: true, output: {} })
      })
      const keyed = await run(["reports", "list", "acme", "--url", "https://app.example.com"], { env: { ...env, VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey }, fetch: signed })
      expect(keyed.code, keyed.stderr).toBe(0)
      expect(signed).toHaveBeenCalledTimes(1)
    })

    it("calls the app directly when the Console does not support forwarding", async () => {
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url) === `${console}/api/projects`) return Response.json({ projects: [app] })
        expect(String(url)).toBe(`${app.url}/_vitehub/rpc/reports.list`)
        expect(new Headers(init?.headers).has("authorization")).toBe(false)
        return operationRpcResponse(url, { ok: true, output: {} })
      })
      const result = await run(["reports", "list", "acme", "--url", app.url], { env, fetch })
      expect(result.code, result.stderr).toBe(0)
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it("warns and calls the app directly when discovery has no project list", async () => {
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url) === `${console}/api/projects`) return Response.json({ cliForwarding: true })
        expect(String(url)).toBe(`${app.url}/_vitehub/rpc/reports.list`)
        expect(new Headers(init?.headers).has("authorization")).toBe(false)
        return operationRpcResponse(url, { ok: true, output: {} })
      })
      const result = await run(["reports", "list", "acme", "--url", app.url], { env, fetch })
      expect(result.code, result.stderr).toBe(0)
      expect(result.stderr).toContain("Console discovery failed")
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it("does not replay a failed proxied operation against the app", async () => {
      const fetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url) === `${console}/api/projects`) return Response.json({ cliForwarding: true, projects: [app] })
        return operationRpcResponse(url, { failure: { code: "CONSOLE_FORWARD_UNREACHABLE", status: 502, why: "The Console could not reach the app." }, ok: false })
      })
      const result = await run(["reports", "delete", "r1", "--yes", "--url", app.url], { env, fetch })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("CONSOLE_FORWARD_UNREACHABLE")
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${console}/api/projects`, `${console}/p/${app.id}/_vitehub/rpc/reports.delete`])
    })

    it("does not dispatch when discovery exhausts the timeout", async () => {
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(`${console}/api/projects`)
        await delay(1000, undefined, { signal: init?.signal ?? undefined })
        return Response.json({ cliForwarding: true, projects: [app] })
      })
      const result = await run(["reports", "list", "acme", "--url", app.url, "--timeout", "200"], { env, fetch })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("Console discovery failed")
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    })

    it("falls back on corrupt saved credentials without printing their contents", async () => {
      const home = await mkdtemp(join(tmpdir(), "vitehub-cli-console-"))
      try {
        await mkdir(join(home, "vitehub"))
        await writeFile(join(home, "vitehub", "credentials.json"), '"vhk_secret')
        const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
          expect(String(url)).toBe(`${app.url}/_vitehub/rpc/reports.list`)
          return operationRpcResponse(url, { ok: true, output: {} })
        })
        const result = await run(["reports", "list", "acme", "--url", app.url, "--json"], { env: { XDG_CONFIG_HOME: home }, fetch })
        expect(result.code, result.stderr).toBe(0)
        expect(result.stderr).toContain("Console discovery failed")
        expect(result.stderr).not.toContain("vhk_secret")
        expect(fetch).toHaveBeenCalledOnce()
      }
      finally {
        await rm(home, { force: true, recursive: true })
      }
    })
  })

  describe("deployed RPC targets", () => {
    const env = {
      VITEHUB_CONSOLE_AUTHORIZATION: "Bearer private-token", VITEHUB_CONSOLE_COOKIE: "session=private-cookie",
      VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey,
    }

    it.each([
      "http://app.example.com", "http://localhost.example.com", "ftp://localhost", "not a url",
      "https://user:password@app.example.com", "https://app.example.com?token=private", "https://app.example.com#fragment",
    ])("rejects unsafe URL %s before sending credentials for reads and writes", async (url) => {
      for (const args of [["reports", "list", "acme"], ["reports", "delete", "r1", "--yes", "--json"]]) {
        const fetch = vi.fn(async () => Response.json({ ok: true, output: {} }))
        const result = await run([...args, "--url", url], { env, fetch })
        expect(fetch).not.toHaveBeenCalled()
        expect(result.code).toBe(1)
        expect(result.stderr + result.stdout).toContain("CLI_R0003")
        expect(result.stderr + result.stdout).not.toMatch(/private|access-secret|password/)
      }
    })

    it.each([
      ["http://localhost:3000/_vitehub", "http://localhost:3000"],
      ["https://app.example.com/base/_vitehub/agents/support", "https://app.example.com/base"],
    ])("rejects the Console URL %s and names the app URL", async (url, app) => {
      const fetch = vi.fn(async () => Response.json({ ok: true, output: {} }))
      const result = await run(["reports", "list", "acme", "--url", url], { env, fetch })
      expect(fetch).not.toHaveBeenCalled()
      expect(result.code).toBe(1)
      expect(result.stderr).toContain(`CLI_R0003: --url is the app URL, not the Console URL. Pass --url ${app}.`)
    })

    it.each(["http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173", "https://app.example.com/base"])("signs calls to safe RPC URL %s, and sends no bearer token or cookie", async (url) => {
      const fetch = vi.fn(async (rpcUrl: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        expect(headers.get("x-vitehub-signature")).toContain("key=CI")
        expect(headers.has("authorization")).toBe(false)
        expect(headers.has("cookie")).toBe(false)
        expect(headers.has(operationExpectedRootsHeader)).toBe(false)
        return operationRpcResponse(rpcUrl, { ok: true, output: { deployed: true } })
      })
      const result = await run(["reports", "list", "acme", "--url", url], { env, fetch })
      expect(result.code).toBe(0)
      expect(fetch).toHaveBeenCalledExactlyOnceWith(`${url}/_vitehub/rpc/reports.list`, expect.any(Object))
      expect(JSON.parse(result.stdout)).toEqual({ deployed: true })
    })
  })

  describe("signed calls", () => {
    async function runTrigger(env: NodeJS.ProcessEnv, fetch: ReturnType<typeof vi.fn>, url = "https://app.example.com", args: string[] = []) {
      const stdout = stream()
      const stderr = stream()
      const plugin = { name: "fixture", vitehub: { operations: [{ export: "ops", load: async () => [trigger], module: "fixture/operations" }] } }
      const code = await runViteHubCli({ args: ["triggers", "run", "nightly", "--url", url, "--yes", ...args], cwd: "/app", env, fetch: fetch as unknown as typeof globalThis.fetch, loadConfig: async () => ({ plugins: [plugin], root: "/app" }), loadNuxtViteConfig: async () => undefined, stderr, stdout })
      return { code, stderr: stderr.output(), stdout: stdout.output() }
    }

    it("signs the RPC call with VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>, and the public key verifies it", async () => {
      const { privateKey, publicKey } = await createConsoleKeyPair()
      const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe("https://app.example.com/_vitehub/rpc/triggers.run")
        const headers = new Headers(init?.headers)
        expect(headers.get("authorization")).toBeNull()
        const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CI: publicKey })
        if (!(keys instanceof Map)) throw new Error(keys.message)
        await expect(verifyConsoleSignature({ headers, keys, method: "POST", origin: "https://app.example.com", url: String(url) })).resolves.toEqual({
          bodySha256: await consoleBodySha256(String(init?.body)),
          caller: { via: "cli" },
          key: "CI",
          ok: true,
        })
        return operationRpcResponse(url, { ok: true, output: { run: { id: "r1", name: "nightly" } } })
      })
      const result = await runTrigger({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: privateKey }, fetch)
      expect(result.stderr).toBe("")
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ run: { id: "r1", name: "nightly" } })
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it.each([
      "http://app.example.com", "http://localhost.example.com", "ftp://localhost", "not a url",
      "https://user:password@app.example.com", "https://app.example.com?token=private", "https://app.example.com#fragment",
    ])("rejects unsafe URL %s before sending credentials", async (url) => {
      const fetch = vi.fn(async () => Response.json({ ok: true, output: {} }))
      const result = await runTrigger({ VITEHUB_CONSOLE_COOKIE: "session=private-cookie", VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey }, fetch, url)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("CLI_R0003: --url")
      expect(fetch).not.toHaveBeenCalled()
      expect(result.stderr).not.toMatch(/private|access-secret|password/)
    })

    it.each(["http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173", "https://app.example.com/base"])("accepts safe URL %s", async (url) => {
      const fetch = vi.fn(async (rpcUrl: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        expect(headers.get("x-vitehub-signature")).toContain("key=CI")
        return operationRpcResponse(rpcUrl, { ok: true, output: { run: { id: "r2" } } })
      })
      const result = await runTrigger({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey }, fetch, url)
      expect(result.code).toBe(0)
      expect(fetch).toHaveBeenCalledExactlyOnceWith(`${url}/_vitehub/rpc/triggers.run`, expect.any(Object))
    })

    it("names the fix when the app refuses the signature", async () => {
      const { privateKey } = await createConsoleKeyPair()
      const fetch = vi.fn(async () => Response.json({ failure: { code: "CONSOLE_KEY_UNKNOWN", fix: "Set the VITEHUB_CONSOLE_KEY_<NAME> line on the app.", why: "This app has no `VITEHUB_CONSOLE_KEY_CI`.", status: 401 }, ok: false }, { status: 401 }))
      const result = await runTrigger({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: privateKey }, fetch)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("CONSOLE_KEY_UNKNOWN: This app has no `VITEHUB_CONSOLE_KEY_CI`.")
      expect(result.stderr).toContain("Set the VITEHUB_CONSOLE_KEY_<NAME> line on the app.")
    })

    it("rejects a malformed private key before it calls the app", async () => {
      const fetch = vi.fn()
      const result = await runTrigger({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: "nope" }, fetch)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("VITEHUB_CONSOLE_PRIVATE_KEY_CI must be the 43-character private key")
      expect(fetch).not.toHaveBeenCalled()
    })
  })

  it("fails with a coded error when no dev server is known, and never guesses a port", async () => {
    const result = await run(["reports", "list", "acme"], { env: {} })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("CLI_R0005: No dev server is running for /app.")
    expect(result.stderr).toContain("Fix: Start the dev server in this project (`nuxt dev` or `vite dev`)")
    expect(result.fetch).not.toHaveBeenCalled()
  })

  it("names the Nuxt project root, not its app/ Vite root, when no dev server is known", async () => {
    const root = await project()
    await mkdir(join(root, "app"))
    await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n")
    const result = await run(["reports", "list", "acme"], { env: {}, root: join(root, "app") })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`CLI_R0005: No dev server is running for ${root}.`)
  })

  it("calls the dev server that wrote .vitehub/dev-server.json for this project", async () => {
    const root = await project()
    await writeFile(join(root, "package.json"), "{}")
    await writeFile(join(root, "server"), "not a directory")
    writeViteHubDevServerFile(root, { root, url: "http://localhost:5199/" })
    const fetch = server("http://localhost:5199")
    const result = await run(["reports", "list", "acme"], { env: { VITEHUB_DEV_SERVER_URL: "http://localhost:4000", VITEHUB_CONSOLE_PRIVATE_KEY_CI: cliPrivateKey }, fetch, root })
    expect(result.code).toBe(0)
    expect(fetch).toHaveBeenCalledOnce()
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get(operationExpectedRootsHeader)).toContain(projectRootHash(root))
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has("x-vitehub-signature")).toBe(false)
  })

  it.skipIf(process.platform === "win32")("writes a JSON error when a project marker cannot be read", async () => {
    const root = await project()
    await symlink("server", join(root, "server"))

    const result = await run(["reports", "list", "acme", "--json"], { root })

    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout).error.message).toContain("ELOOP")
    expect(result.fetch).not.toHaveBeenCalled()
  })

  it("refuses a dev server that runs another project", async () => {
    const root = await project()
    const other = server("http://localhost:5173", { [operationRootHeader]: projectRootHash("/some/other/project") })
    const refused = await run(["reports", "list", "acme"], { fetch: other, root })
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain("INTERNAL_R0025: The server at http://localhost:5173 runs another project")
    const own = server("http://localhost:5173", { [operationRootHeader]: projectRootHash(root) })
    expect((await run(["reports", "list", "acme"], { fetch: own, root })).code).toBe(0)
  })

  it("reports bad JSON with CLI_R0003, never undefined", async () => {
    const result = await run(["reports", "rich", "--body", "{bad"])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("--body must be valid JSON")
    expect(result.stderr).toContain("Usage: vitehub reports rich")
    const json = await run(["reports", "rich", "--items", "[bad", "--json"])
    expect(JSON.parse(json.stdout).error).toMatchObject({ code: "CLI_R0003", fix: expect.stringContaining("--help") })
    expect(json.stdout).not.toContain("undefined")
    const input = await run(["reports", "rich", "--input", "{nope"])
    expect(input.stderr).toContain("--input must be valid JSON")
    expect(input.fetch).not.toHaveBeenCalled()
  })

  it("reads every kind of input from flags", async () => {
    const sent = async (...args: string[]) => {
      const [url, init] = (await run(["reports", "rich", ...args])).fetch.mock.calls[0]!
      return operationRpcRequest(url, init!.body).input
    }
    expect(await sent("--body", '{"a":[1]}', "--items", '[{"id":"x"}]')).toEqual({ body: { a: [1] }, items: [{ id: "x" }] })
    expect(await sent("--label", "null", "--count", "null")).toEqual({ count: null, label: null })
    expect(await sent("--label", "text", "--count", "3")).toEqual({ count: 3, label: "text" })
    expect(await sent("--mixed", "12")).toEqual({ mixed: "12" })
    expect(await sent("--scores", "1,2", "--scores", "3")).toEqual({ scores: [1, 2, 3] })
    const wrong = await run(["reports", "rich", "--limit", "1.5"])
    expect(wrong.stderr).toContain("--limit must be a whole number")
  })

  it("takes the whole input from --input, as JSON or from a file, and lets flags override it", async () => {
    const root = await project()
    await writeFile(join(root, "input.json"), JSON.stringify({ limit: 7, team: "from-file" }))
    const sent = async (...args: string[]) => {
      const [url, init] = (await run(["reports", "list", ...args], { cwd: root, root })).fetch.mock.calls[0]!
      return operationRpcRequest(url, init!.body).input
    }
    expect(await sent("--input", '{"team":"inline","limit":2}')).toEqual({ limit: 2, team: "inline" })
    expect(await sent("--input", "@input.json")).toEqual({ limit: 7, team: "from-file" })
    expect(await sent("--input", "@input.json", "--limit", "9")).toEqual({ limit: 9, team: "from-file" })
    const missing = await run(["reports", "list", "--input", "@nothing.json"], { cwd: root, root })
    expect(missing.stderr).toContain("--input could not read nothing.json")
  })

  it("fails to load when two operations are the same command", async () => {
    const clash = defineOperation({ ...list, name: "reports.other", cli: { command: ["reports", "list"] } })
    await expect(run(["reports"], { operations: [list, clash] })).rejects.toMatchObject({ name: "OperationDefinitionError", operation: "reports.other" })
  })

  it("lists the operations as a Definition kind", async () => {
    const result = await run(["inspect", "definitions", "--kind", "operation", "--json"])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).definitions[0].definitions.map((definition: { name: string }) => definition.name)).toEqual(["digest.get", "reports.delete", "reports.fail", "reports.list", "reports.rich"])
  })
})

describe("operation modules", () => {
  function appConfig(options: { plugins?: string[], resolve?: string } = {}): string {
    return [
      "import { fileURLToPath } from 'node:url'",
      "",
      "const reports = {",
      "  name: 'reports-app',",
      "  vitehub: { operations: [{ module: fileURLToPath(new URL('./server/operations/reports.ts', import.meta.url)) }] },",
      "}",
      "",
      ...options.plugins ?? [],
      "export default {",
      `  resolve: ${options.resolve ?? "{ alias: [{ find: /^~\\//, replacement: fileURLToPath(new URL('./', import.meta.url)) }] }"},`,
      `  plugins: [reports${options.plugins ? ", digest" : ""}],`,
      "}",
      "",
    ].join("\n")
  }

  const reportsModule = [
    "import * as v from 'valibot'",
    "import { defineOperation } from '@vite-hub/runtime/operations'",
    "import { listReports } from './lib/reports'",
    "",
    "export default defineOperation({",
    "  name: 'reports.list',",
    "  description: 'List the reports of a team.',",
    "  section: 'reports',",
    "  kind: 'read',",
    "  mcp: { catalog: true },",
    "  input: v.object({ team: v.string() }),",
    "  run: ({ team }) => listReports(team),",
    "})",
    "",
  ].join("\n")

  async function app(files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "vitehub-cli-operation-modules-"))
    cleanup.push(root)
    await symlink(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "junction")
    for (const [file, contents] of Object.entries({ "package.json": "{\"type\":\"module\"}\n", "vite.config.ts": appConfig(), ...files })) {
      await mkdir(dirname(join(root, file)), { recursive: true })
      await writeFile(join(root, file), contents)
    }
    return root
  }

  function runBuiltCli(root: string, args: string[]) {
    const cli = pathToFileURL(join(import.meta.dirname, "../dist/index.js")).href
    const script = `import { runViteHubCli } from ${JSON.stringify(cli)}\nprocess.exitCode = await runViteHubCli({ args: ${JSON.stringify(args)} })\n`
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { cwd: root, encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: join(root, ".config") } })
    return { code: result.status, stderr: result.stderr, stdout: result.stdout }
  }

  it("loads a module whose imports have no extension or use a Vite alias", async () => {
    const root = await app({
      "server/operations/reports.ts": reportsModule,
      "server/operations/lib/reports.ts": "import { teams } from '~/server/utils/teams'\n\nexport const listReports = (team: string) => teams.includes(team) ? [{ team, title: 'Weekly sales' }] : []\n",
      "server/utils/teams.ts": "export const teams = ['acme']\n",
    })

    const result = runBuiltCli(root, ["reports", "--help"])

    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(/^ {2}list\b.*List the reports of a team\./m)
  }, 60_000)

  it("names an operation without a name from the path of its file", async () => {
    const root = await app({
      "server/operations/archive/list.ts": reportsModule.replace(/^ {2}(?:name|section):.*\n/gm, "").replace("'./lib/reports'", "'../lib/reports'"),
      "server/operations/lib/reports.ts": "export const listReports = (team: string) => [{ team, title: 'Weekly sales' }]\n",
      "vite.config.ts": appConfig().replace("operations/reports.ts', import.meta.url)) }", "operations/archive/list.ts', import.meta.url)), path: 'archive/list' }"),
    })

    const result = runBuiltCli(root, ["archive", "--help"])

    expect(result.stderr).toBe("")
    expect(result.stdout).toMatch(/^ {2}list\b.*List the reports of a team\./m)
  }, 60_000)

  it("reports a module that fails to load with CLI_OPERATIONS_LOAD_FAILED", async () => {
    const root = await app({ "server/operations/reports.ts": "import { listReports } from './lib/missing'\n\nexport default listReports\n" })

    const result = runBuiltCli(root, ["reports", "--help"])

    expect(result.stderr).toContain("CLI_OPERATIONS_LOAD_FAILED")
    expect(result.stderr).toContain(`The CLI could not read the operations of reports-app from the \`default\` export of ${join(root, "server/operations/reports.ts")}, so their commands are missing.`)
    expect(result.stderr).toContain("lib/missing")
    expect(result.stderr).toContain("import server-only modules, such as Nitro virtual modules, inside `run`")
  }, 60_000)

  it("loads a CommonJS module that a plugin contributes next to a TypeScript module", async () => {
    const root = await app({
      "server/operations/reports.ts": reportsModule,
      "server/operations/lib/reports.ts": "export const listReports = (team: string) => [{ team, title: 'Weekly sales' }]\n",
      "plugins/digest.cjs": [
        "const v = require('valibot')",
        "const { defineOperation } = require('@vite-hub/runtime/operations')",
        "",
        "module.exports = defineOperation({",
        "  name: 'digest.get',",
        "  description: 'Read the weekly digest.',",
        "  section: 'digest',",
        "  kind: 'read',",
        "  mcp: { catalog: true },",
        "  input: v.object({}),",
        "  run: () => ({ title: 'Weekly digest' }),",
        "})",
        "",
      ].join("\n"),
      "vite.config.ts": appConfig({ plugins: ["const digest = { name: 'digest-plugin', vitehub: { operations: [{ module: fileURLToPath(new URL('./plugins/digest.cjs', import.meta.url)) }] } }", ""] }),
    })

    const digest = runBuiltCli(root, ["digest", "--help"])
    const reports = runBuiltCli(root, ["reports", "--help"])

    expect(digest.stderr).toBe("")
    expect(digest.stdout).toMatch(/^ {2}get\b.*Read the weekly digest\./m)
    expect(reports.stdout).toMatch(/^ {2}list\b.*List the reports of a team\./m)
  }, 60_000)

  it("resolves the tsconfig paths of a Vite config with resolve.tsconfigPaths", async () => {
    const root = await app({
      "server/operations/reports.ts": reportsModule,
      "server/operations/lib/reports.ts": "import { teams } from '@utils/teams'\n\nexport const listReports = (team: string) => teams.includes(team) ? [{ team, title: 'Weekly sales' }] : []\n",
      "server/utils/teams.ts": "export const teams = ['acme']\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@utils/*": ["./server/utils/*"] } } }),
      "vite.config.ts": appConfig({ resolve: "{ tsconfigPaths: true }" }),
    })

    const result = runBuiltCli(root, ["reports", "--help"])

    expect(result.stderr).toBe("")
    expect(result.stdout).toMatch(/^ {2}list\b.*List the reports of a team\./m)
  }, 60_000)
})
