import { fileURLToPath } from "node:url"

import { consoleOperations, defineConsoleOperation, teamsList } from "@vite-hub/internal/console-operations"
import { setupCommandNames } from "@vite-hub/internal/operation-definition"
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
const cliPaths = consoleOperations.flatMap(({ cli, name }) => cli ? [[name, cli.default && cli.command === cli.namespace ? [cli.namespace] : [cli.namespace, cli.command]] as const] : [])
const cliCommands: Record<string, Array<string | undefined>> = {}
for (const [, [namespace, command]] of cliPaths) (cliCommands[namespace] ??= []).push(command)

describe("the Console account operations, the Console MCP, and the CLI", () => {
  it("has one MCP tool for each operation, and a reason for each other tool", () => {
    const contract = consoleOperations.flatMap(({ mcp }) => mcp ? [mcp.name] : [])
    expect(tools).toEqual([...contract, ...Object.keys(mcpOnly)].sort())
    expect(new Set(consoleOperations.map(({ name }) => name)).size).toBe(consoleOperations.length)
  })

  it("has a reason for each operation without an MCP tool or a CLI command", () => {
    for (const operation of consoleOperations) {
      if (!operation.mcp || !operation.cli) expect(operation.reason, operation.name).toBeTruthy()
    }
    expect(() => defineConsoleOperation()({ ...teamsList, cli: false })).toThrow(/need a reason/)
    expect(() => defineConsoleOperation()({ ...teamsList, mcp: false })).toThrow(/need a reason/)
    expect(defineConsoleOperation()({ ...teamsList, cli: false, reason: "It needs a browser." }).cli).toBe(false)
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

  it("maps each Console UI action to an operation, to a reason, or to pending", () => {
    const names = new Set<string>(consoleOperations.map(({ name }) => name))
    for (const [action, mapping] of Object.entries(consoleUiActions)) {
      if (mapping === "pending") continue
      if ("operation" in mapping) expect(names, action).toContain(mapping.operation)
      else expect(mapping.uiOnly, action).toMatch(/\w+ \w+/)
    }
  })
})
