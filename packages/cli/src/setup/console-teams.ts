import { parseArgs } from "node:util"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { openConsole } from "./console-apps.ts"
import { setupExitCodes, table, writeSetupError, writeSetupJson } from "./envelope.ts"

import type { ViteHubCliCommand } from "@vite-hub/internal/cli"

/** A team of the person, as `GET /api/teams` and the `list_teams` MCP tool give it. */
export interface ConsoleTeam {
  id: string
  name: string
  slug: string
  logo: string | null
  roles: string[]
  /** The team that a call acts on when it names none: the team of the API key. */
  default: boolean
}

const usage = "vitehub teams list [--console <url>] [--json]"
const teamsUsage = "vitehub teams <list> [args...]"
const listHelp = "List the teams that you are a member of, with your roles. The default team, the team of your Console key, is marked. A key from `vitehub login` acts on any of them: pass --team <id|slug> to another command. A key made in the Console acts only on its team."

/** `vitehub teams`: the CLI side of the `list_teams` tool of the Console MCP. */
export const teamsCommand: ViteHubCliCommand = {
  description: "List the teams that you are a member of in the ViteHub Console. Matches the `list_teams` tool of the Console MCP. Needs `vitehub login`.",
  name: "teams",
  usage: teamsUsage,
  run: async (args, context) => {
    const json = args.includes("--json")
    try {
      const [command, ...rest] = args
      if (command === undefined || command === "-h" || command === "--help") {
        context.stdout.write(`Usage: ${teamsUsage}\n\n${teamsCommand.description}\n\n  ${usage}\n    ${listHelp}\n`)
        return setupExitCodes.done
      }
      if (command !== "list") throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] Unknown command \`vitehub teams ${command}\`. Usage: ${teamsUsage}` })
      let parsed
      try {
        parsed = parseArgs({ allowPositionals: true, args: rest, options: { console: { type: "string" }, help: { default: false, short: "h", type: "boolean" }, json: { default: false, type: "boolean" } }, strict: true })
      }
      catch (error: unknown) {
        throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${error instanceof Error ? error.message : String(error)} Usage: ${usage}` })
      }
      const { positionals, values } = parsed
      if (values.help) {
        context.stdout.write(`Usage: ${usage}\n\n${listHelp}\n`)
        return setupExitCodes.done
      }
      if (positionals.length) throw cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] Got ${JSON.stringify(positionals[0])}. Usage: ${usage}` })
      const client = await openConsole(context, values.console)
      const { body } = await client.request("/api/teams")
      // SAFETY: `GET /api/teams` answers `{ teams }` with the teams of the person.
      const teams = Array.isArray(body.teams) ? body.teams as ConsoleTeam[] : []
      if (values.json) writeSetupJson(context, { console: client.origin, teams })
      else context.stdout.write(teams.length ? `${table([["id", "name", "slug", "roles", "default"], ...teams.map(team => [team.id, team.name, team.slug, team.roles.join(","), team.default ? "yes" : ""])])}\n` : "You are not a member of a team. Open the Console to make one.\n")
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
}
