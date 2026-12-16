import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { consoleOperations } from "@vite-hub/internal/console-operations"
import { setupCommandNames } from "@vite-hub/internal/operation-definition"
import { commandOf } from "@vite-hub/internal/operations"
import { describe, expect, it } from "vitest"

import { discoverMcpTools } from "../../mcp/src/vite.ts"
import { setupCommands } from "../src/setup/index.ts"
import { consoleUiActions } from "./console-ui-actions/index.ts"
import { runSetup } from "./setup-helpers.ts"

const passthrough = "It forwards a call to an operation of a linked app by name, with any input, so it has no fixed input schema to put in the contract. The app's own generated commands are its CLI side: run them with `--url <app>` and an app signing key."
const mcpOnly: Record<string, string> = {
  "get-page": "A docs tool. Agents read the same pages at https://vitehub.dev/llms.txt.",
  "list-pages": "A docs tool. Agents read the same pages at https://vitehub.dev/llms.txt.",
  "list_operations": `${passthrough} \`vitehub project get --url <app>\` lists the operation names.`,
  "read_operation": passthrough,
  "run_destructive_operation": `${passthrough} For a destructive change, answer the prompt or pass \`--yes\`.`,
  "run_operation": passthrough,
}

const consoleRoot = fileURLToPath(new URL("../../console/", import.meta.url))
const tools = discoverMcpTools({ rootDir: consoleRoot }).map(tool => tool.name).sort()
const cliPaths = consoleOperations.flatMap((operation) => {
  if (operation.exclude?.cli !== undefined) return []
  const [namespace = "", command] = commandOf(operation)
  return [[operation.name, operation.cli?.default && command === namespace ? [namespace] : [namespace, command]] as const]
})
const cliCommands: Record<string, Array<string | undefined>> = {}
for (const [, [namespace, command]] of cliPaths) (cliCommands[namespace] ??= []).push(command)

describe("the Console account operations, the Console MCP, and the CLI", () => {
  it("has one MCP tool for each operation, and a reason for each other tool", () => {
    const contract = consoleOperations.flatMap(({ mcp }) => mcp && "tool" in mcp ? [mcp.tool] : [])
    expect(tools).toEqual([...contract, ...Object.keys(mcpOnly)].sort())
    expect(new Set(consoleOperations.map(({ name }) => name)).size).toBe(consoleOperations.length)
  })

  it("has a reason for each operation without an MCP tool or a CLI command", () => {
    for (const operation of consoleOperations) {
      if (!operation.mcp) expect(operation.exclude?.mcp, operation.name).toBeTruthy()
      for (const reason of Object.values(operation.exclude ?? {})) expect(reason, operation.name).toMatch(/\w+ \w+/)
    }
  })

  it("runs each CLI namespace before the project config loads", () => {
    for (const [, path] of cliPaths) expect(setupCommandNames).toContain(path[0])
  })

  it.each(Object.entries(cliCommands))("lists one `vitehub %s` command for each operation", async (namespace, commands) => {
    expect(setupCommands.map(({ name }) => name)).toContain(namespace)
    if (commands.length === 1 && commands[0] === undefined) return
    const help = await runSetup([namespace, "--help"], process.cwd())
    const listed = [...help.stdout.matchAll(/^ {2}vitehub \S+ (\S+)/gmu)].map(match => match[1])
    expect(listed.sort()).toEqual(commands.sort())
  })

  it.each(cliPaths.map(([name, path]) => [name, path.join(" ")]))("%s runs as `vitehub %s`", async (_name, command) => {
    const help = await runSetup([...command.split(" "), "--help"], process.cwd())
    expect(help.exitCode, help.stderr).toBe(0)
    expect(help.stdout).toContain("Usage:")
  })

  it("maps each Console UI action to an operation with an MCP tool and a CLI command, or to a reason", () => {
    for (const [action, mapping] of Object.entries(consoleUiActions)) {
      if ("operation" in mapping) {
        const operation = consoleOperations.find(({ name }) => name === mapping.operation)
        expect(operation, action).toBeDefined()
        if (!operation?.mcp) expect(operation?.exclude?.mcp, action).toBeTruthy()
      }
      else expect(mapping.uiOnly.trim(), action).toMatch(/\w+ \w+/)
    }
  })

  it("lists each exception in the docs, with the same reason", () => {
    const docs = readFileSync(fileURLToPath(new URL("../../../docs/content/docs/console/mcp.md", import.meta.url)), "utf8")
    const section = docs.split(/^### Console actions and operations without a tool or command$/m)[1]?.split(/^##/m)[0] ?? ""
    const rows = [...section.matchAll(/^\| `([^`]+)` \| (.+) \|$/gm)].map(([, name, reason]) => [name!, reason!] as const)
    const expected = [
      ...Object.entries(consoleUiActions).flatMap(([action, mapping]) => "uiOnly" in mapping ? [[action, mapping.uiOnly] as const] : []),
      ...consoleOperations.flatMap(({ exclude, name }) => {
        const reason = exclude?.mcp ?? exclude?.cli
        return reason ? [[name, `${[exclude?.mcp && "MCP", exclude?.cli && "CLI"].filter(Boolean).join(" and ")}: ${reason}`] as const] : []
      }),
    ]
    expect(rows).toEqual(expected)
  })
})
