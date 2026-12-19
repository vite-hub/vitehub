import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { createRegistry } from "whocalls"
import { checkBoundary, checkInterfaces, cliSurface, mcpSurface } from "whocalls/check"
import { toolOf } from "whocalls/mcp"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createMcpHandler } from "@vite-hub/mcp/runtime"
import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"
import { setupCommandNames } from "@vite-hub/internal/operation-definition"
import { commandOf } from "@vite-hub/internal/operations"

import { runSetup } from "../../cli/test/setup-helpers.ts"
import { consoleOperationHandler, consoleRegistry, serveConsoleOperation } from "../server/console-operations/index.ts"
import { consoleUiActions } from "./console-ui-actions/index.ts"

import type { H3Event } from "h3"
import type { McpToolDefinition } from "vite-hub/mcp"
import type { Result } from "whocalls"
import type { BoundaryAdapter, McpTool, SurfaceEntry } from "whocalls/check"
import type { ConsoleOperationCall } from "../server/console-operations/index.ts"

const passthrough = "It forwards a call to an operation of a linked app by name, with any input, so it has no fixed input schema to put in the contract. The app's own generated commands are its CLI side: run them with `--url <app>` and an app signing key."
const mcpOnly: Record<string, string> = {
  "get-page": "A docs tool. Agents read the same pages at https://vitehub.dev/llms.txt.",
  "list-pages": "A docs tool. Agents read the same pages at https://vitehub.dev/llms.txt.",
  "list_operations": `${passthrough} \`vitehub project get --url <app>\` lists the operation names.`,
  "read_operation": passthrough,
  "run_destructive_operation": `${passthrough} For a destructive change, answer the prompt or pass \`--yes\`.`,
  "run_operation": passthrough,
}

const origin = "https://console.example.com"
const person = { email: "ada@example.com", id: "u-ada", name: "Ada" }
const tools = Object.fromEntries(Object.entries(import.meta.glob<McpToolDefinition>("../server/mcp/tools/*.ts", { eager: true, import: "default" }))
  .map(([file, tool]) => [file.replace(/^.*\/(.*)\.ts$/, "$1"), tool]))
const mcpServer = createMcpHandler({
  name: "ViteHub",
  publicRoute: "/mcp",
  route: "/mcp/account",
  tools,
  verify: async () => [undefined, { clientId: "client", clientName: "test", scopes: Object.keys(consoleOAuthScopes), user: person }],
})

interface McpAnswer {
  error?: { message: string }
  result?: { content?: Array<{ text: string }>, tools?: McpTool[] }
}

async function mcp(method: string, params?: unknown): Promise<McpAnswer> {
  const req = new Request(`${origin}/mcp/account`, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    headers: { "accept": "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2025-11-25" },
    method: "POST",
  })
  return await (await mcpServer({ req, url: new URL(req.url) } as unknown as H3Event)).json() as McpAnswer
}

function httpCall(name: string, input: unknown): ConsoleOperationCall {
  const request = new Request(`${origin}/api/operations/${name}`, { body: JSON.stringify(input), headers: { "content-type": "application/json", origin }, method: "POST" })
  return { identity: { user: person }, request, surface: "console" }
}

async function servedTools(): Promise<McpTool[]> {
  return (await mcp("tools/list")).result?.tools ?? []
}

async function mcpEntries(): Promise<SurfaceEntry[]> {
  return mcpSurface(consoleRegistry, await servedTools()).map(entry => mcpOnly[entry.id] === undefined ? entry : { id: entry.id, only: mcpOnly[entry.id]! })
}

const commandNames = new Map(consoleRegistry.operations.filter(({ exclude }) => exclude?.cli === undefined).map((operation) => {
  const [namespace = "", ...command] = commandOf(operation)
  return [(operation.cli?.default && command.join(" ") === namespace ? [namespace] : [namespace, ...command]).join(" "), operation.name]
}))

async function cliEntries(): Promise<SurfaceEntry[]> {
  const commands: string[][] = []
  for (const namespace of new Set([...commandNames.keys()].map(command => command.split(" ")[0]!))) {
    const help = await runSetup([namespace, "--help"], process.cwd(), {}, { terminal: true })
    const listed = [...help.stdout.matchAll(/^ {2}(\S+) (\S+)/gmu)].filter(match => match[1] === namespace).map(match => [namespace, match[2]!])
    commands.push(...commandNames.has(namespace) ? [[namespace]] : listed)
  }
  return cliSurface(commands.map(command => ({ command, operation: commandNames.get(command.join(" ")) ?? command.join(".") })))
}

const pageRoot = fileURLToPath(new URL("../../vite-hub/src/console/runtime/", import.meta.url))

function uiEntries(): SurfaceEntry[] {
  const calls = globSync("{client,components}/**/*.{ts,vue}", { cwd: pageRoot }).flatMap(file =>
    [...readFileSync(`${pageRoot}${file}`, "utf8").matchAll(/\bconsoleOperation\("([^"]+)"/g)].map(([, name]) => ({ id: `${file} ${name}`, operations: [name!] })))
  const actions = Object.entries(consoleUiActions).map(([id, action]) => "operation" in action ? { id, operations: [action.operation] } : { id, only: action.uiOnly })
  return [...calls, ...actions]
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the Console account operations on the CLI, MCP, HTTP, and the Console page", () => {
  it("serves or excludes each operation on every interface, except two that the Console page does not call", async () => {
    const { problems } = checkInterfaces(consoleRegistry, {
      cli: await cliEntries(),
      http: consoleOperationHandler(httpCall("account.whoami", {}), origin).surface(),
      mcp: await mcpEntries(),
      ui: uiEntries(),
    })
    const unused = ["account.whoami", "invitations.mine"].map(operation => expect.objectContaining({ caller: "ui", code: "MISSING", operation }))
    expect(problems.filter(({ severity }) => severity === "error")).toEqual(unused)
    expect(problems.filter(({ severity }) => severity !== "error").map(({ code }) => code)).toEqual(["MCP_TOO_MANY_TOOLS"])
  })

  it("serves each account tool as whocalls describes it", async () => {
    const served = (await servedTools()).filter(({ name }) => mcpOnly[name] === undefined)
    for (const { annotations, description, inputSchema, name, title } of served) {
      const operation = consoleRegistry.operations.find(({ mcp: entry }) => entry && "tool" in entry && entry.tool === name)
      expect({ annotations, description, inputSchema, name, title }, name).toEqual(operation && toolOf(operation))
    }
  })

  it("runs no write on HTTP or MCP that the registry refuses", async () => {
    const refusing = createRegistry(consoleRegistry.operations, { ...consoleRegistry.options, allow: () => ({ needs: "a test that allows it" }) })
    const codes = new Map<string, string>()
    const http: BoundaryAdapter<ConsoleOperationCall> = {
      name: "http",
      async call(probing, name, input) {
        vi.spyOn(consoleRegistry, "call").mockImplementation(probing.call)
        const result = await (await serveConsoleOperation(httpCall(name, input), origin)).json() as Result
        codes.set(`http ${name}`, result.ok ? "ok" : result.failure.code)
        return result
      },
    }
    const account: BoundaryAdapter<ConsoleOperationCall> = {
      name: "mcp",
      async call(probing, name, input) {
        vi.spyOn(consoleRegistry, "call").mockImplementation(probing.call)
        const operation = probing.get(name)
        const tool = operation && toolOf(operation)
        if (!tool) return probing.call(name, input, { app: httpCall(name, input), caller: "mcp" })
        const { result } = await mcp("tools/call", { arguments: input, name: tool.name })
        const why = result?.content?.[0]?.text ?? ""
        const code = why.split(":")[0]!
        codes.set(`mcp ${name}`, code)
        return { changed: "no", durationMs: 0, failure: { code, why }, ok: false, operation: name }
      },
    }
    const input = { clientId: "c-1", email: "bob@example.com", grants: ["comments-write"], id: "a-1", invite: "i-1", label: "Docs", name: "API_KEY", session: "s-1", to: "t-2", url: "https://app.example.com", value: "v" }
    const { problems } = await checkBoundary(refusing, [http, account], {
      denied: { app: httpCall("account.whoami", {}) },
      operations: Object.fromEntries(refusing.operations.map(({ name }) => [name, name.startsWith("trash.") ? { ...input, kind: "app" } : input])),
    })
    expect(problems).toEqual([])
    expect([...codes].filter(([, code]) => code !== "WHOCALLS_NOT_ALLOWED")).toEqual([])
    expect(codes.size).toBeGreaterThan(40)
  })

  it("runs each CLI namespace before the project config loads", () => {
    for (const command of commandNames.keys()) expect(setupCommandNames).toContain(command.split(" ")[0])
  })

  it.each([...commandNames.keys()])("runs `vitehub %s`", async (command) => {
    const help = await runSetup([...command.split(" "), "--help"], process.cwd())
    expect(help.exitCode, help.stderr).toBe(0)
    expect(help.stdout).toContain("Usage:")
  })

  it("lists each exception in the docs, with the same reason", () => {
    const docs = readFileSync(fileURLToPath(new URL("../../../docs/content/docs/console/mcp.md", import.meta.url)), "utf8")
    const section = docs.split(/^### Console actions and operations without a tool or command$/m)[1]?.split(/^##/m)[0] ?? ""
    const rows = [...section.matchAll(/^\| `([^`]+)` \| (.+) \|$/gm)].map(([, name, reason]) => [name!, reason!] as const)
    const expected = [
      ...Object.entries(consoleUiActions).flatMap(([action, mapping]) => "uiOnly" in mapping ? [[action, mapping.uiOnly] as const] : []),
      ...consoleRegistry.operations.flatMap(({ exclude, name }) => {
        const reason = exclude?.mcp ?? exclude?.cli
        return reason ? [[name, `${[exclude?.mcp && "MCP", exclude?.cli && "CLI"].filter(Boolean).join(" and ")}: ${reason}`] as const] : []
      }),
    ]
    expect(rows).toEqual(expected)
  })
})
