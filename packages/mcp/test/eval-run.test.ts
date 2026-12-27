import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { MockLanguageModelV4 } from "ai/test"
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { mcpBudgetCost, mcpReport, normalizeToolList } from "is-mcp-ok"
import { z } from "zod"

import { readMcpEvalRun, runMcpEval } from "../src/eval.ts"
import { defineMcpTool } from "../src/index.ts"
import { createMcpHandler } from "../src/runtime.ts"

import type { H3Event } from "h3"
import type { McpEvalCase, McpEvalRun, McpEvalSize } from "../src/eval.ts"

const realFetch = globalThis.fetch

const deleted: string[] = []
const searchText = "Queue retries: see /docs/queue#retries. ".repeat(10)

const handler = createMcpHandler({
  name: "docs",
  route: "/mcp",
  instructions: "Search the docs before you answer.",
  tools: {
    "search-docs": defineMcpTool({
      description: "Search the docs.",
      input: z.strictObject({ query: z.string() }),
      annotations: { readOnlyHint: true },
      handler: () => searchText,
    }),
    "delete-page": defineMcpTool({
      description: "Delete a docs page.",
      input: z.object({ path: z.string() }),
      handler: ({ path }) => {
        deleted.push(path)
        return "deleted"
      },
    }),
    toString: defineMcpTool({ description: "Show the docs name.", handler: () => "docs" }),
  },
})

async function serve(input: string | URL | Request, init?: RequestInit, handle = handler): Promise<Response> {
  const req = new Request(input, init)
  return await handle({ req, url: new URL(req.url) } as unknown as H3Event)
}

const usage = { inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined }, outputTokens: { total: 10, text: 10, reasoning: undefined } }

function docsModel(followUpError?: Error) {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      if (prompt.at(-1)?.role === "tool") {
        if (followUpError) throw followUpError
        return { content: [{ type: "text", text: "Queue retries are in /docs/queue." }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }
      }
      return {
        content: [
          { type: "tool-call", toolCallId: "call-1", toolName: "search-docs", input: JSON.stringify({ query: "queue retries" }) },
          { type: "tool-call", toolCallId: "call-2", toolName: "delete-page", input: JSON.stringify({ path: "/docs/queue" }) },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage,
        warnings: [],
      }
    },
  })
}

const cases: McpEvalCase[] = [
  {
    id: "queue-retries",
    kind: "bad",
    origin: { type: "issue", url: "https://github.com/vite-hub/vitehub/issues/1" },
    prompt: "How do Queue retries work?",
    expect: { calls: [{ tool: "search-docs", args: { query: "~retries" } }], finalTextMust: ["/docs/queue"] },
  },
  {
    id: "say-hello",
    kind: "control",
    origin: { type: "synthetic" },
    prompt: "Say hello.",
    expect: { maxCalls: 0 },
  },
]

let out: string

beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), "mcp-eval-"))
  deleted.length = 0
  vi.stubGlobal("fetch", serve)
  vi.spyOn(process.stdout, "write").mockImplementation(() => true)
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  process.exitCode = undefined
  await rm(out, { force: true, recursive: true })
})

describe("runMcpEval", () => {
  it.each([["--max-chars", "zero"], ["--max-chars"], ["--format"], ["--input"]])("rejects invalid Readerly flags before starting: %s %s", async (...args) => {
    const fetchMcp = vi.fn(serve)
    vi.stubGlobal("fetch", fetchMcp)
    const model = docsModel()

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--out", out, "--case", "queue-retries", "--format", "json", ...args] })

    expect(fetchMcp).not.toHaveBeenCalled()
    expect(model.doGenerateCalls).toHaveLength(0)
    expect(report.outDir).toBeUndefined()
    expect(report.exitCode).not.toBe(0)
    expect(process.exitCode).toBe(report.exitCode)
    if (args[0] !== "--format") expect(JSON.parse(stdout())).toMatchObject({ status: "failed" })
  })

  it.each([
    { agent: "", ci: "true" },
    { agent: "claude-code", ci: "true" },
    { agent: "", ci: "false" },
  ])("annotates text diagnostics in GitHub Actions (AI_AGENT=$agent, CI=$ci)", async ({ agent, ci }) => {
    vi.stubEnv("GITHUB_ACTIONS", "true")
    vi.stubEnv("AI_AGENT", agent)
    vi.stubEnv("CI", ci)
    const missingTool = { ...cases[0]!, expect: { calls: [{ tool: "missing-tool" }] } }
    const check = () => [{ message: "Tool list warning: 50%\r\nCheck the schema." }]

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases: [missingTool], models: {}, check, argv: ["--dry-run", "--format", "text"] })

    expect(report.exitCode).toBe(1)
    expect(stderr()).toMatch(/^::error::.*missing-tool/m)
    expect(stderr()).toContain("::warning title=tool-list::Tool list warning: 50%25%0D%0ACheck the schema.\n")
  })

  it.each(["json", "jsonl"])("finalizes %s output without annotations when eval work throws", async (format) => {
    vi.stubEnv("GITHUB_ACTIONS", "true")
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.method === "POST") {
        const rpc = await request.clone().json()
        if (rpc && typeof rpc === "object" && "method" in rpc && rpc.method === "tools/list") return new Response("Unavailable", { status: 503 })
      }
      return serve(request)
    })

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: {}, argv: ["--dry-run", "--format", format] })

    expect(report.exitCode).toBe(1)
    expect(process.exitCode).toBe(1)
    expect(report.problems).toEqual([expect.stringContaining("503")])
    expect(stderr()).not.toMatch(/^::(?:error|warning)\b/m)
    const output = format === "json" ? JSON.parse(stdout()) : JSON.parse(stdout().trimEnd().split("\n").at(-1)!)
    expect(output).toMatchObject(format === "json" ? { status: "failed" } : { type: "result", status: "failed" })
  })

  it("finalizes JSONL after streaming a diagnostic and hitting a bad output path", async () => {
    const path = join(out, "file")
    await writeFile(path, "not a directory")
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: {}, check: () => [{ message: "Tool list warning" }], argv: ["--dry-run", "--format", "jsonl", "--out", path] })

    expect(report.exitCode).toBe(1)
    const records = stdout().trimEnd().split("\n").map(line => JSON.parse(line))
    expect(records).toContainEqual(expect.objectContaining({ type: "diagnostic", message: "Tool list warning" }))
    expect(records.at(-1)).toMatchObject({ type: "result", status: "failed" })
  })

  it.each(["agent", "jsonl"])("hides sample logs from %s in quiet mode and quotes the summary path", async (format) => {
    const path = join(out, "model's output")
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--quiet", "--format", format, "--case", "queue-retries", "--samples", "1", "--out", path] })

    expect(report.exitCode).toBe(0)
    expect(stdout()).not.toContain("queue-retries #1")
    const output = format === "agent" ? stdout() : stdout().trimEnd().split("\n").map(line => JSON.parse(line)).find(record => record.type === "next")?.message
    expect(output).toContain(`cat -- '${out}/model'\\''s output/summary.md'`)
  })

  it("rejects redirects for MCP requests with custom authentication", async () => {
    const fetchMcp = vi.fn(serve)
    vi.stubGlobal("fetch", fetchMcp)

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp", headers: { "x-api-key": "test-key" } }, cases, models: {}, argv: ["--dry-run"] })

    expect(report.exitCode).toBe(0)
    expect(fetchMcp).toHaveBeenCalled()
    for (const [input, init] of fetchMcp.mock.calls) {
      const request = new Request(input, init)
      expect(request.headers.get("x-api-key")).toBe("test-key")
      expect(request.redirect).toBe("error")
    }
  })

  it("falls back to legacy initialization when discovery reports a legacy version", async () => {
    const methods: string[] = []
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      const rpc = await request.clone().json()
      if (!rpc || typeof rpc !== "object" || !("method" in rpc) || typeof rpc.method !== "string") throw new Error("Expected an MCP request")
      methods.push(rpc.method)
      if (rpc.method === "server/discover") {
        if (!("id" in rpc)) throw new Error("Expected a request id")
        return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2025-11-25"] } } })
      }
      return serve(request)
    })

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: {}, argv: ["--dry-run"] })

    expect(report.exitCode).toBe(0)
    expect(methods).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list"])
  })

  it("runs read-only tools, records the other calls without running them, and writes the results", async () => {
    const model = docsModel()
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--out", out] })

    expect(deleted).toEqual([])
    expect(report.exitCode).toBe(1)
    expect(process.exitCode).toBe(1)
    expect(report.cases.map(result => [result.id, result.status, result.samples.length, result.passRate])).toEqual([
      ["queue-retries", "pass", 2, 1],
      ["say-hello", "fail", 2, 0],
    ])
    expect(model.doGenerateCalls[0]?.prompt[0]).toEqual({ role: "system", content: "Search the docs before you answer." })

    const rows = (await readFile(join(out, "results.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      id: "queue-retries",
      kind: "bad",
      model: "mock",
      sample: 1,
      pass: true,
      finalText: "Queue retries are in /docs/queue.",
      usage: { input: 200, output: 20, cacheRead: 40 },
      calls: [
        { tool: "search-docs", args: { query: "queue retries" }, executed: true, resultChars: searchText.length },
        { tool: "delete-page", args: { path: "/docs/queue" }, executed: false, resultChars: "not executed: tool is not read-only".length },
      ],
    })
    expect(rows[0].steps).toHaveLength(2)
    expect(rows[0].calls[0]).toEqual({ tool: "search-docs", args: { query: "queue retries" }, executed: true, resultChars: searchText.length, ms: expect.any(Number), isError: false })
    expect(rows[0].calls[1]).not.toHaveProperty("ms")
    expect(rows[0].mcpMs).toBeLessThanOrEqual(rows[0].ms)
    expect(rows[2].checks).toEqual([{ name: "maxCalls", pass: false, reason: "2 call(s), the limit is 0." }])

    const tools = JSON.parse(await readFile(join(out, "tools.json"), "utf8"))
    expect(tools.tools.map((tool: { name: string }) => tool.name)).toEqual(["search-docs", "delete-page", "toString"])
    const summary = await readFile(join(out, "summary.md"), "utf8")
    expect(summary).toContain("| queue-retries | bad | 2 | 100% | pass |")
    expect(summary).toContain("| control | 0 | 1 | 0 | 0 |")
    expect(summary).toContain("- Tool calls: 8")
  })

  it("checks the cases against the live tool list in a dry run, with no model call", async () => {
    const model = docsModel()
    const check = vi.fn(() => [{ tool: "delete-page", message: "A tool that deletes needs destructiveHint." }])
    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: [{ ...cases[0]!, expect: { calls: [{ tool: "search-docs", args: { q: "retries" } }], notCalls: ["remove-page"] } }],
      models: { mock: model },
      check,
      argv: ["--dry-run"],
    })

    expect(model.doGenerateCalls).toHaveLength(0)
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ tools: expect.arrayContaining([expect.objectContaining({ name: "delete-page" })]) }))
    expect(report.findings[0]).toEqual({ tool: "delete-page", message: "A tool that deletes needs destructiveHint." })
    expect(report.problems).toEqual([
      "queue-retries: \"q\" is not in the input schema of \"search-docs\".",
      "queue-retries: expect.notCalls names \"remove-page\", which is not in tools/list.",
    ])
    expect(report.exitCode).toBe(1)
  })

  it("enforces patternProperties with additionalProperties false during dry-run preflight", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.method === "POST") {
        const rpc = await request.clone().json()
        if (rpc && typeof rpc === "object" && "method" in rpc && "id" in rpc && rpc.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              resultType: "complete",
              tools: [{
                name: "tag",
                description: "Tag an item.",
                inputSchema: {
                  type: "object",
                  patternProperties: { "^x-": { type: "string" } },
                  additionalProperties: false,
                },
              }],
            },
          })
        }
      }
      return serve(request)
    })

    const base = { kind: "bad" as const, origin: { type: "synthetic" }, prompt: "Tag it." }
    const ok = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: [{ ...base, id: "ok", expect: { calls: [{ tool: "tag", args: { "x-name": "ok" } }] } }],
      models: {},
      argv: ["--dry-run"],
    })
    expect(ok.exitCode).toBe(0)
    expect(ok.problems).toEqual([])

    const rejected = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: [
        { ...base, id: "extra", expect: { calls: [{ tool: "tag", args: { unrelated: "no" } }] } },
        { ...base, id: "bad-type", expect: { calls: [{ tool: "tag", args: { "x-name": 123 } }] } },
      ],
      models: {},
      argv: ["--dry-run"],
    })
    expect(rejected.exitCode).toBe(1)
    expect(rejected.problems).toEqual([
      "extra: \"unrelated\" is not in the input schema of \"tag\".",
      "bad-type: \"x-name\" does not match the input schema of \"tag\".",
    ])
  })

  it("passes a dry run with no cases and fails a model run with no cases", async () => {
    const dry = join(out, "no-cases")
    const model = docsModel()
    const options = { server: { url: "https://docs.example.com/mcp" }, cases: [], models: { mock: model } }
    const report = await runMcpEval({ ...options, argv: ["--dry-run", "--out", dry] })

    expect(report.problems).toEqual([])
    expect(report.exitCode).toBe(0)
    expect(Object.keys(JSON.parse(await readFile(join(dry, "size.json"), "utf8")).tools).toSorted()).toEqual(["delete-page", "search-docs", "toString"])
    const run = await runMcpEval({ ...options, argv: [] })
    expect(run.problems).toEqual(["No cases."])
    expect(run.exitCode).toBe(1)
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it("keeps the result text only with --traces, and reads the run back", async () => {
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--case", "queue-retries", "--samples", "1"] })
    const plain = await readMcpEvalRun(out)
    expect(plain.samples[0]?.calls[0]).not.toHaveProperty("result")

    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--case", "queue-retries", "--samples", "1", "--traces"] })
    const { run, samples } = await readMcpEvalRun(out)

    expect(run).toMatchObject({ model: "mock", toolCalls: 2, fixedTokens: 100 })
    expect(samples.map(sample => sample.calls.map(call => call.result))).toEqual([[searchText, undefined]])
  })

  it("reports the is-mcp-ok findings and token budget of the raw tools/list, and keeps the exit code", async () => {
    const dry = join(out, "mcp-ok")
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: {}, check: () => [{ message: "Own rule." }], argv: ["--dry-run", "--out", dry] })
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", join(out, "model"), "--case", "queue-retries", "--samples", "1"] })
    const rawList = JSON.parse(await readFile(join(out, "model", "tools.json"), "utf8"))
    const expected = mcpReport(normalizeToolList({ initialize: { instructions: "Search the docs before you answer." }, tools: rawList.tools }))
    const size: McpEvalSize = JSON.parse(await readFile(join(dry, "size.json"), "utf8"))

    expect(report.exitCode).toBe(0)
    expect(expected.diagnostics.length).toBeGreaterThan(0)
    expect(report.findings[0]).toEqual({ message: "Own rule." })
    const found = report.findings.slice(1)
    expect(found.map(finding => [finding.code, finding.tool])).toEqual(expected.diagnostics.toSorted((a, b) => ["info", "warn", "error"].indexOf(b.severity) - ["info", "warn", "error"].indexOf(a.severity)).map(diagnostic => [diagnostic.code, diagnostic.tool]))
    expect(found.every(finding => finding.fix)).toBe(true)
    expect(size.budget).toEqual(expected.budget)
    const summary = await readFile(join(dry, "summary.md"), "utf8")
    expect(summary).toContain(`is-mcp-ok estimates ${mcpBudgetCost(expected.budget)} Claude tokens for the raw tool list and the server instructions.`)
    expect(summary).toContain(`${found[0]?.code} `)
    expect(summary).toContain("Fix: ")
  })

  it("scans the server name and missing instructions from the server/discover result", async () => {
    const tool = "search_knowledge_base_for_archived_release_notes"
    const handle = createMcpHandler({
      name: "documentation",
      route: "/mcp",
      tools: {
        [tool]: defineMcpTool({ description: "Search archived release notes.", handler: () => "notes" }),
      },
    })
    let discovered: unknown
    let tools: unknown
    const requestBody = z.object({ method: z.string() })
    const serverInfo = "io.modelcontextprotocol/serverInfo"
    const discoverReply = z.looseObject({ result: z.looseObject({ _meta: z.object({ [serverInfo]: z.unknown() }), instructions: z.string().optional() }) })
    const toolsReply = z.object({ result: z.object({ tools: z.array(z.unknown()) }) })
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      const message = request.method === "POST" ? requestBody.parse(await request.clone().json()) : undefined
      const response = await serve(request, undefined, handle)
      if (message?.method === "server/discover") {
        const reply = discoverReply.parse(await response.json())
        delete reply.result.instructions
        discovered = { serverInfo: reply.result._meta[serverInfo] }
        return Response.json(reply, { headers: response.headers })
      }
      if (message?.method === "tools/list") tools = toolsReply.parse(await response.clone().json()).result.tools
      return response
    })

    const server = { url: "https://docs.example.com/mcp" }
    const report = await runMcpEval({ server, cases: [], models: {}, argv: ["--dry-run", "--out", out] })
    expect(report.exitCode).toBe(0)
    const expected = mcpReport(normalizeToolList({ initialize: discovered, tools }))

    expect(expected.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "MCP0007", tool }),
      expect.objectContaining({ code: "MCP0009" }),
    ]))
    expect(report.findings.map(({ code, tool }) => [code, tool])).toEqual(expected.diagnostics.toSorted((a, b) => ["info", "warn", "error"].indexOf(b.severity) - ["info", "warn", "error"].indexOf(a.severity)).map(diagnostic => [diagnostic.code, diagnostic.tool]))
  })

  it("writes size.json with the characters the model reads, and compares a dry run with it", async () => {
    const model = docsModel()
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--out", out, "--case", "queue-retries", "--samples", "1"] })
    const size: McpEvalSize = JSON.parse(await readFile(join(out, "size.json"), "utf8"))
    const { run } = await readMcpEvalRun(out)

    expect(size.instructionsChars).toBe("Search the docs before you answer.".length)
    const modelTools = model.doGenerateCalls[0]?.tools?.filter(tool => tool.type === "function") ?? []
    expect(modelTools.map(tool => tool.name)).toEqual(["search-docs", "delete-page", "toString"])
    expect(size.tools).toEqual(Object.fromEntries(modelTools.map(tool => [tool.name, tool.name.length + (tool.description?.length ?? 0) + JSON.stringify(tool.inputSchema).length])))
    expect(size.chars).toBe(size.instructionsChars + Object.values(size.tools).reduce((total, chars) => total + chars, 0))
    expect(run.size).toEqual(size)
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(`| Total | ${size.chars} |`)

    const baseline = join(out, "size-baseline.json")
    const baselineTools = new Map(Object.entries(size.tools))
    const added = baselineTools.get("toString")!
    baselineTools.delete("toString")
    baselineTools.set("search-docs", size.tools["search-docs"]! + 10)
    baselineTools.set("constructor", 40)
    const budget = size.budget!
    const baselineBudget = { ...budget, total: budget.total + 7, tools: budget.tools.map(tool => tool.tool === "search-docs" ? { ...tool, total: tool.total + 7 } : tool) }
    await writeFile(baseline, JSON.stringify({ ...size, surface: "0".repeat(64), chars: size.chars + 50 - added, tools: Object.fromEntries(baselineTools), budget: baselineBudget }))
    const dry = join(out, "dry")
    const dryModel = docsModel()
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: dryModel }, argv: ["--dry-run", "--baseline", baseline, "--out", dry] })
    const summary = await readFile(join(dry, "summary.md"), "utf8")

    expect(dryModel.doGenerateCalls).toHaveLength(0)
    expect(report.exitCode).toBe(0)
    expect(JSON.parse(await readFile(join(dry, "size.json"), "utf8"))).toEqual(size)
    expect(summary).toContain(`| \`search-docs\` | ${size.tools["search-docs"]} | -10 |`)
    expect(summary).toContain(`| \`toString\` | ${added} | new |`)
    expect(summary).toContain("| `constructor` | removed | -40 |")
    expect(summary).toContain(`is-mcp-ok estimates ${mcpBudgetCost(budget)} Claude tokens for the raw tool list and the server instructions (-7 against the baseline).`)

    await writeFile(baseline, JSON.stringify({ ...size, budget: undefined }))
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: {}, argv: ["--dry-run", "--baseline", baseline, "--out", dry] })
    expect(await readFile(join(dry, "summary.md"), "utf8")).toContain(`is-mcp-ok estimates ${mcpBudgetCost(budget)} Claude tokens for the raw tool list and the server instructions.`)
  })

  it("reads a version 1 run written before sample timing", async () => {
    const sample = {
      id: "say-hello", kind: "control", model: "mock", sample: 1, pass: true, checks: [], calls: [],
      finalText: "Hello", usage: { input: 100, output: 10 }, steps: [{ calls: [], usage: { input: 100, output: 10 } }],
    }
    const run: McpEvalRun = {
      version: 1, server: "https://docs.example.com/mcp", surface: "surface", model: "mock",
      date: "2026-01-01T00:00:00Z", cases: [], usage: sample.usage, toolCalls: 0,
    }
    await writeFile(join(out, "run.json"), JSON.stringify(run))
    await writeFile(join(out, "results.jsonl"), `${JSON.stringify(sample)}\n`)

    const saved = await readMcpEvalRun(out)
    expect(saved).toEqual({ run, samples: [sample] })
    expectTypeOf(saved.samples[0]!).toMatchTypeOf<{ ms?: number, mcpMs?: number }>()
    expectTypeOf(saved.samples[0]!.ms).toEqualTypeOf<number | undefined>()
    expectTypeOf(saved.samples[0]!.mcpMs).toEqualTypeOf<number | undefined>()
  })

  it.each([
    { counts: [100, undefined], expected: 100 },
    { counts: [undefined, undefined], expected: undefined },
    { counts: [100, 0], expected: 0 },
  ])("uses only reported first-step counts for fixedTokens: $counts", async ({ counts, expected }) => {
    const model = new MockLanguageModelV4({
      doGenerate: counts.map(total => ({
        content: [{ type: "text", text: "Hello" }], finishReason: { unified: "stop", raw: "stop" },
        usage: { ...usage, inputTokens: { ...usage.inputTokens, total } }, warnings: [],
      })),
    })
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--out", out, "--case", "say-hello", "--samples", "2"] })

    expect(report.exitCode).toBe(0)
    const { run } = await readMcpEvalRun(out)
    if (expected === undefined) expect(run).not.toHaveProperty("fixedTokens")
    else expect(run.fixedTokens).toBe(expected)
  })

  it("runs the chosen case with a fixed number of samples", async () => {
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--case", "queue-retries", "--samples", "1"] })

    expect(report.cases.map(result => [result.id, result.samples.length])).toEqual([["queue-retries", 1]])
    expect(report.exitCode).toBe(0)
  })

  it("preserves completed tool calls and charges usage when a later step fails", async () => {
    const model = docsModel(new Error("Provider unavailable"))
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--out", out, "--case", "queue-retries", "--samples", "3", "--max-tokens", "150"] })

    expect(model.doGenerateCalls).toHaveLength(3)
    const samples = report.cases[0]?.samples
    expect(samples).toHaveLength(2)
    expect(samples?.[0]).toMatchObject({ error: "Provider unavailable", pass: false, usage: { input: 100, output: 10, cacheRead: 20 }, calls: [{ tool: "search-docs", executed: true }, { tool: "delete-page", executed: false }] })
    expect(samples?.[0]?.steps).toHaveLength(1)
    expect(report.cases[0]?.passRate).toBe(0)
    expect(report.exitCode).toBe(1)
  })

  it("reports an incomplete case when the budget skips a required sample", async () => {
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--case", "queue-retries", "--samples", "2", "--max-tokens", "150"] })

    expect(report.cases[0]).toMatchObject({ status: "incomplete", passRate: 1, samples: [{ pass: true }] })
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain("| queue-retries | bad | 1 | 100% | incomplete |")
    expect(report.exitCode).toBe(1)
    expect(process.exitCode).toBe(1)
  })

  it("does not pass when the budget cuts off the last sample's tool follow-up", async () => {
    const model = docsModel()
    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" }, cases: [{ ...cases[0]!, expect: { maxCalls: 2 } }], models: { mock: model },
      argv: ["--out", out, "--samples", "1", "--max-tokens", "100"],
    })

    expect(model.doGenerateCalls).toHaveLength(1)
    expect(report.cases[0]?.status).toBe("incomplete")
    expect(report.exitCode).toBe(1)
  })

  it("runs cases concurrently with --concurrency while serializing results.jsonl and resultsHash deterministically", async () => {
    const manyCases: McpEvalCase[] = Array.from({ length: 6 }, (_, index) => ({
      id: `case-${index}`,
      kind: "control",
      origin: { type: "synthetic" },
      prompt: `Prompt ${index}`,
      expect: { maxCalls: 0 },
    }))
    let inFlight = 0
    let maxInFlight = 0
    const slowModel = () => new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const text = JSON.stringify(prompt)
        const match = /Prompt (\d+)/.exec(text)
        const index = Number(match?.[1] ?? 0)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, (6 - index) * 10))
        inFlight -= 1
        return { content: [{ type: "text", text: `Done ${index}` }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }
      },
    })

    const sequentialOut = join(out, "seq")
    const parallelOut = join(out, "par")
    const seqReport = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: manyCases,
      models: { mock: slowModel() },
      argv: ["--out", sequentialOut, "--samples", "1", "--concurrency", "1", "--quiet"],
    })
    maxInFlight = 0
    const parReport = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: manyCases,
      models: { mock: slowModel() },
      argv: ["--out", parallelOut, "--samples", "1", "--concurrency", "4", "--quiet"],
    })

    expect(seqReport.exitCode).toBe(0)
    expect(parReport.exitCode).toBe(0)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(parReport.cases.map(entry => entry.id)).toEqual(manyCases.map(entry => entry.id))

    const parText = await readFile(join(parallelOut, "results.jsonl"), "utf8")
    const parRows = parText.trim().split("\n").map(line => JSON.parse(line) as { id: string, finalText: string })
    expect(parRows.map(row => [row.id, row.finalText])).toEqual(manyCases.map((entry, index) => [entry.id, `Done ${index}`]))

    const { createHash } = await import("node:crypto")
    expect(parReport.run?.resultsHash).toBe(createHash("sha256").update(parText).digest("hex"))
  })

  it("charges completed steps across active samples before launching follow-ups", async () => {
    const model = docsModel()
    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: [cases[0]!, { ...cases[0]!, id: "another" }],
      models: { mock: model },
      argv: ["--out", out, "--samples", "1", "--concurrency", "2", "--max-tokens", "150", "--quiet"],
    })
    expect(model.doGenerateCalls.length).toBeLessThanOrEqual(3)
    expect(report.exitCode).toBe(1)
  })

  it("enforces --max-tokens launch gating under --concurrency and rejects invalid --concurrency", async () => {
    const manyCases: McpEvalCase[] = Array.from({ length: 6 }, (_, index) => ({
      id: `budget-${index}`,
      kind: "control",
      origin: { type: "synthetic" },
      prompt: `Budget ${index}`,
      expect: { maxCalls: 0 },
    }))
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
        return { content: [{ type: "text", text: "Ok" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }
      },
    })
    const capped = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: manyCases,
      models: { mock: model },
      argv: ["--out", join(out, "capped"), "--samples", "1", "--concurrency", "2", "--max-tokens", "150", "--quiet"],
    })
    expect(capped.exitCode).toBe(1)
    expect(model.doGenerateCalls.length).toBeLessThan(6)
    expect(capped.cases.length).toBeLessThan(6)

    const badFlag = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases,
      models: { mock: model },
      argv: ["--dry-run", "--concurrency", "0"],
    })
    expect(badFlag.exitCode).toBe(1)
    expect(badFlag.problems).toContain("--concurrency must be a positive integer.")
  })
})

function stderr(): string {
  return vi.mocked(process.stderr.write).mock.calls.map(([chunk]) => String(chunk)).join("")
}

function stdout(): string {
  return vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk)).join("")
}

describe("runMcpEval with a baseline", () => {
  async function baselineRun(edit: (run: McpEvalRun) => void = () => {}): Promise<string> {
    const first = join(out, "first")
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", first, "--samples", "1"] })
    const run: McpEvalRun = JSON.parse(await readFile(join(first, "run.json"), "utf8"))
    edit(run)
    const path = join(out, "baseline.json")
    await writeFile(path, JSON.stringify(run))
    process.exitCode = undefined
    return path
  }

  it("writes run.json with the surface hash, the case hashes, and the totals", async () => {
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--samples", "1"] })
    const run: McpEvalRun = JSON.parse(await readFile(join(out, "run.json"), "utf8"))

    expect(run).toMatchObject({ version: 1, server: "https://docs.example.com/mcp", model: "mock", modelId: "mock-model-id", usage: { input: 400, output: 40, cacheRead: 80 }, toolCalls: 4 })
    expect(run.surface).toMatch(/^[0-9a-f]{64}$/)
    expect(run.surface).toBe(report.surface)
    expect(run.cases.map(testCase => [testCase.id, testCase.samples, testCase.passed, testCase.passRate, testCase.status])).toEqual([
      ["queue-retries", 1, 1, 1, "pass"],
      ["say-hello", 1, 0, 0, "fail"],
    ])
    expect(run.cases[0]?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(`- Surface: ${run.surface}`)
  })

  it("shows the baseline and the delta of each case, and flags a case that passed every baseline sample and fails now", async () => {
    const baseline = await baselineRun((run) => {
      run.cases = run.cases.map(testCase => testCase.id === "say-hello"
        ? { ...testCase, samples: 2, passed: 2, passRate: 1, status: "pass" }
        : { ...testCase, samples: 2, passed: 1, passRate: 0.5, status: "fail" })
    })
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--baseline", baseline] })
    const summary = await readFile(join(out, "summary.md"), "utf8")

    expect(summary).toContain("| Case | Kind | Samples | Pass rate | Baseline | Delta | Status |")
    expect(summary).toContain("| queue-retries | bad | 2 | 100% | 50% | +50 | pass |")
    expect(summary).toContain("| say-hello | control | 2 | 0% | 100% | -100 | fail, regression |")
    expect(summary).toContain("- say-hello passed every baseline sample and fails now.")
    expect(report.baseline).toEqual({ stale: [], regressions: ["say-hello"], warnings: [] })
  })

  it("scores the cases with budgets, and shows the score of the baseline folder", async () => {
    const budgets = { toolListTokens: 100, resultTokens: 10, answerTokens: 10, mcpMsPerCall: 1000, idealCalls: { "queue-retries": 1 } }
    const first = join(out, "first")
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", first, "--samples", "1"], budgets })
    process.exitCode = undefined
    expect(await readFile(join(first, "summary.md"), "utf8")).toMatch(/\| queue-retries \| bad \| 1 \| 100% \| 87 \| pass \|\n\| say-hello \| control \| 1 \| 0% \| n\/a \| fail \|/)

    const second = join(out, "second")
    await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", second, "--samples", "1", "--baseline", join(first, "run.json")], budgets })
    const summary = await readFile(join(second, "summary.md"), "utf8")
    expect(summary).toContain("| Case | Kind | Samples | Pass rate | Baseline | Delta | Score | Score baseline | Score delta | Status |")
    expect(summary).toContain("| queue-retries | bad | 1 | 100% | 100% | 0 | 87 | 87 | 0 | pass |")
    expect(summary).toContain("Score: 87 of 100 (0 since the baseline). Points lost: answer 0.0, calls 13.3, tokens 0.0, time 0.0.")
  })

  it.each(["subset", "edited", "control"])("does not report an aggregate score delta for a %s run", async (scenario) => {
    const budgets = { toolListTokens: 100, resultTokens: 10, answerTokens: 10, mcpMsPerCall: 1000, idealCalls: { "queue-retries": 1, "say-hello": 1 } }
    const first = join(out, "first")
    const second = join(out, "second")
    const server = { url: "https://docs.example.com/mcp" }
    const scoredCases = cases.map(testCase => testCase.id === "say-hello" ? { ...testCase, expect: { finalTextMust: ["Hello!"] } } : testCase)
    await runMcpEval({ server, cases: scoredCases, models: { mock: docsModel() }, argv: ["--out", first, "--samples", "1"], budgets })
    const selection = scenario === "subset" ? ["--case", "queue-retries"] : scenario === "control" ? ["--case", "say-hello"] : []
    const current = scenario === "edited" ? scoredCases.map(testCase => ({ ...testCase, prompt: `${testCase.prompt} Be brief.` })) : scoredCases
    const scoring = scenario === "control" ? { ...budgets, idealCalls: { "queue-retries": 1 } } : budgets
    await runMcpEval({ server, cases: current, models: { mock: docsModel() }, argv: ["--out", second, "--samples", "1", "--baseline", join(first, "run.json"), ...selection], budgets: scoring })
    const summary = await readFile(join(second, "summary.md"), "utf8")
    expect(summary).not.toContain("since the baseline)")
    expect(summary).toContain(scenario === "control" ? "Score: n/a" : scenario === "subset" ? "Score: 87 of 100" : "Score: 43 of 100")
    if (scenario === "subset") {
      expect(summary).toContain("Baseline score: 43 of 100")
      expect(summary).toContain("| queue-retries | bad | 1 | 100% | 100% | 0 | 87 | 87 | 0 | pass |")
    }
  })

  it.each(["copied", "mismatched", "untimed", "malformed", "replaced"])("runs with a %s baseline without changing the model result", async (scenario) => {
    const budgets = { toolListTokens: 100, resultTokens: 10, answerTokens: 10, mcpMsPerCall: 1000, idealCalls: { "queue-retries": 1 } }
    const first = join(out, "first")
    const second = join(out, "second")
    const server = { url: "https://docs.example.com/mcp" }
    const args = ["--samples", "1", "--case", "queue-retries"]
    const saved = await runMcpEval({ server, cases, models: { mock: docsModel() }, argv: ["--out", first, ...args] })
    const runPath = join(first, "run.json")
    const baseline = join(first, ["copied", "mismatched"].includes(scenario) ? "baseline.json" : "run.json")
    const resultsPath = join(first, "results.jsonl")
    if (scenario === "copied") {
      await writeFile(baseline, JSON.stringify(saved.run))
      await rm(runPath)
    }
    if (scenario === "mismatched") await writeFile(baseline, JSON.stringify({ ...saved.run, resultsHash: "0".repeat(64) }))
    if (scenario === "untimed") {
      const { samples } = await readMcpEvalRun(first)
      await writeFile(resultsPath, `${JSON.stringify({ ...samples[0], mcpMs: undefined })}\n`)
    }
    if (scenario === "malformed") await writeFile(resultsPath, "not JSON\n")
    if (scenario === "replaced") {
      const { samples } = await readMcpEvalRun(first)
      await writeFile(resultsPath, `${JSON.stringify({ ...samples[0], mcpMs: 2000 })}\n`)
    }
    const report = await runMcpEval({ server, cases, models: { mock: docsModel() }, argv: ["--out", second, "--baseline", baseline, ...args], budgets })
    expect(report.exitCode).toBe(0)
    expect(report.cases).toHaveLength(1)
    const summary = await readFile(join(second, "summary.md"), "utf8")
    expect(summary).toContain("Score: 87 of 100")
    if (scenario === "copied") expect(summary).toContain("(0 since the baseline)")
    else expect(summary).not.toContain("Score baseline")
  })

  it("does not compare an edited case with the baseline case of the same ID", async () => {
    const baseline = await baselineRun()
    const edited = cases.map(testCase => testCase.id === "queue-retries"
      ? { ...testCase, expect: { ...testCase.expect, finalTextMust: ["/docs/queue#retries"] } }
      : testCase)
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases: edited, models: { mock: docsModel() }, argv: ["--out", out, "--baseline", baseline] })

    expect(report.baseline?.regressions).toEqual([])
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain("| queue-retries | bad | 2 | 0% | n/a | n/a | fail |")
    expect(report.exitCode).toBe(1)
  })

  it("warns when the baseline used a different model", async () => {
    const baseline = await baselineRun((run) => {
      run.model = "haiku"
    })
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--baseline", baseline] })
    const warning = "The baseline used the model \"haiku\", and this run uses \"mock\". Compare runs of the same model."

    expect(report.baseline?.warnings).toEqual([warning])
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(`> [!WARNING]\n> ${warning}`)
  })

  it("warns when the model ID changed under the same key", async () => {
    const baseline = await baselineRun((run) => {
      run.modelId = "older-model-id"
    })
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--out", out, "--baseline", baseline] })
    const warning = 'The model "mock" used ID "older-model-id" in the baseline and uses "mock-model-id" now. Compare runs of the same model.'

    expect(report.baseline?.warnings).toEqual([warning])
    expect(await readFile(join(out, "summary.md"), "utf8")).toContain(`> [!WARNING]\n> ${warning}`)
  })

  it("passes a dry run when the tool list and the cases match the baseline, with no model call", async () => {
    const baseline = await baselineRun()
    const model = docsModel()
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: model }, argv: ["--dry-run", "--baseline", baseline] })

    expect(model.doGenerateCalls).toHaveLength(0)
    expect(report.baseline?.stale).toEqual([])
    expect(report.exitCode).toBe(0)
    expect(process.exitCode).toBeUndefined()
  })

  it("reports an invalid run baseline when its size budget has no tool list", async () => {
    const baseline = await baselineRun()
    const run: McpEvalRun = JSON.parse(await readFile(baseline, "utf8"))
    const { ratio, instructions, total } = run.size!.budget!
    await writeFile(baseline, JSON.stringify({ ...run, size: { ...run.size, budget: { ratio, instructions, total } } }))

    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases, models: { mock: docsModel() }, argv: ["--dry-run", "--baseline", baseline] })

    expect(report.problems).toContain(`--baseline ${baseline}: the file is not the run.json or the size.json of an MCP eval run (version 1).`)
    expect(report.exitCode).toBe(1)
  })

  it("fails a dry run when the tool list or the cases changed since the baseline", async () => {
    const baseline = await baselineRun((run) => {
      run.surface = "0".repeat(64)
      run.cases.push({ ...run.cases[0]!, id: "old-case" })
    })
    const model = docsModel()
    const edited = [{ ...cases[0]!, prompt: "How do Queue retries work now?" }, cases[1]!]
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases: edited, models: { mock: model }, argv: ["--dry-run", "--baseline", baseline] })

    expect(model.doGenerateCalls).toHaveLength(0)
    expect(report.baseline?.stale).toEqual([
      `The tool list or the server instructions changed: surface ${report.surface?.slice(0, 12)}, the baseline has 000000000000.`,
      "queue-retries: the case changed since the baseline.",
      "old-case: the baseline has this case, but the cases do not.",
    ])
    expect(report.exitCode).toBe(1)
    expect(process.exitCode).toBe(1)
  })

  it("reports dry-run drift even when a removed tool invalidates a case", async () => {
    const baseline = await baselineRun()
    const withoutTools = createMcpHandler({ name: "docs", route: "/mcp", instructions: "Search the docs before you answer.", tools: {} })
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => serve(input, init, withoutTools))
    const added = [...cases, { ...cases[1]!, id: "new-case" }]
    const model = docsModel()
    const report = await runMcpEval({ server: { url: "https://docs.example.com/mcp" }, cases: added, models: { mock: model }, argv: ["--dry-run", "--baseline", baseline, "--format", "json"] })

    expect(report.problems).toEqual([expect.stringContaining("search-docs")])
    expect(report.baseline?.stale).toEqual([
      expect.stringContaining("The tool list or the server instructions changed"),
      "new-case: the case is not in the baseline.",
    ])
    const output = JSON.parse(String(vi.mocked(process.stdout.write).mock.lastCall?.[0]))
    expect(output).toMatchObject({ schema: "vitehub.mcp-eval/v1", status: "failed", result: { tools: 0, cases: 3 } })
    expect(output.diagnostics.map((diagnostic: { message: string }) => diagnostic.message)).toEqual([...report.problems, ...report.baseline?.stale ?? []])
    expect(model.doGenerateCalls).toHaveLength(0)
    expect(report.exitCode).toBe(1)
  })

  it("stops before MCP or model calls when case loading is already aborted", async () => {
    const fetchMcp = vi.fn(serve)
    vi.stubGlobal("fetch", fetchMcp)
    const model = docsModel()

    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases,
      models: { mock: model },
      signal: AbortSignal.abort(),
      argv: ["--out", out],
    })

    expect(report.exitCode).toBe(1)
    expect(report.problems).toEqual([expect.stringContaining("aborted while loading eval cases")])
    expect(fetchMcp).not.toHaveBeenCalled()
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it("rejects remote case deadlines above the timer limit without fetching", async () => {
    const fetchMcp = vi.fn(serve)
    vi.stubGlobal("fetch", fetchMcp)
    const model = docsModel()

    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: "https://docs.example.com/cases.jsonl",
      models: { mock: model },
      timeoutMs: 2_592_000_000,
      argv: ["--out", out],
    })

    expect(report.exitCode).toBe(1)
    expect(report.problems).toEqual([expect.stringContaining("2147483647")])
    expect(fetchMcp).not.toHaveBeenCalled()
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it("reports caller cancellation while reading a remote case body", async () => {
    const caller = new AbortController()
    const body = new ReadableStream<Uint8Array>({
      pull(stream) {
        caller.abort()
        stream.close()
      },
    }, { highWaterMark: 0 })
    const fetchCases = vi.fn((_input: URL, init: RequestInit) => {
      expect(init.signal?.aborted).toBe(false)
      return Promise.resolve(new Response(body))
    })
    vi.stubGlobal("fetch", fetchCases)
    const model = docsModel()

    const report = await runMcpEval({
      server: { url: "https://docs.example.com/mcp" },
      cases: "https://docs.example.com/cases.jsonl",
      models: { mock: model },
      signal: caller.signal,
      argv: ["--out", out],
    })

    expect(report.exitCode).toBe(1)
    expect(report.problems).toEqual([expect.stringContaining("aborted while loading eval cases")])
    expect(fetchCases).toHaveBeenCalledTimes(1)
    expect(fetchCases.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it("aborts a stalled remote eval cases response at the deadline with no model call", async () => {
    let socketAborted = false
    let markAborted!: () => void
    const aborted = new Promise<void>((resolve) => { markAborted = resolve })
    const server = createServer((req, res) => {
      if (req.url === "/cases.jsonl") {
        res.writeHead(200, { "content-type": "application/x-ndjson" })
        res.write("{\"id\":\"stalled\",")
        res.on("close", () => {
          if (!res.writableEnded) {
            socketAborted = true
            markAborted()
          }
        })
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject)
        resolve()
      })
    })
    const { port } = server.address() as AddressInfo
    const casesUrl = `http://127.0.0.1:${port}/cases.jsonl`
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (target.startsWith(`http://127.0.0.1:${port}`)) return realFetch(input, init)
      return serve(input, init)
    })
    const model = docsModel()
    try {
      const report = await runMcpEval({
        server: { url: "https://docs.example.com/mcp" },
        cases: casesUrl,
        models: { mock: model },
        timeoutMs: 120,
        argv: ["--dry-run"],
      })

      expect(report.exitCode).toBe(1)
      expect(report.problems).toEqual([expect.stringMatching(/timed out after 120ms while loading eval cases/i)])
      expect(report.problems[0]).toContain(casesUrl)
      expect(model.doGenerateCalls).toHaveLength(0)
      await aborted
      expect(socketAborted).toBe(true)
    }
    finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
