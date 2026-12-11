/*
 * Defines the database export options and help text. Parses CLI arguments
 * without loading the database configuration or running an export.
 */

import type { ViteHubCliStreams } from "@vite-hub/internal/cli"

export const exportUsage = "vitehub database export [--remote] [--stage <name>] [--database <name>] [--output <file>] [--timeout-ms <ms>]"

interface ExportArgs {
  database?: string
  output?: string
  remote: boolean
  stage?: string
  timeoutMs?: number
}

export function parseExportArgs(args: string[]): ExportArgs | string {
  const parsed: ExportArgs = { remote: false }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--remote") {
      parsed.remote = true
      continue
    }
    const option = (["--database", "--output", "--stage", "--timeout-ms"] as const).find(name => arg === name || arg.startsWith(`${name}=`))
    if (!option) return `Unknown option: ${arg}`
    const value = arg === option ? args[++index] : arg.slice(option.length + 1)
    if (!value || value.startsWith("-")) return `${option} requires a value.`
    if (option === "--timeout-ms") {
      const timeoutMs = Number(value)
      if (!/^\d+$/.test(value) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return "--timeout-ms must be a whole number from 1 to 2147483647."
      parsed.timeoutMs = timeoutMs
      continue
    }
    if (option === "--database") parsed.database = value
    else if (option === "--output") parsed.output = value
    else parsed.stage = value
  }
  return parsed
}

export function writeExportUsage(context: Pick<ViteHubCliStreams, "stdout">): void {
  context.stdout.write([
    `Usage: ${exportUsage}`,
    "",
    "Writes a SQL dump of each database, or of the one that `--database` names.",
    "Without `--remote`, it reads the local SQLite file that `vitehub database migrate` uses.",
    "SQLite, libSQL, and D1 dumps use the format of `wrangler d1 export`.",
    "",
    "Options:",
    "  --remote           Read the remote database: Cloudflare D1 with CLOUDFLARE_ACCOUNT_ID",
    "                     and CLOUDFLARE_API_TOKEN, D1 HTTP, remote libSQL, or Postgres with pg_dump.",
    "  --stage <name>     Load Vite env files for this mode. Variables from the current",
    "                     process take precedence.",
    "  --database <name>  Export only this database.",
    "  --output <file>    SQL file to write. Defaults to",
    "                     .vitehub/exports/database/<name>-<local|remote>-<time>.sql.",
    "  --timeout-ms <ms>  Total time limit for each export through the Cloudflare D1 API.",
    "                     Defaults to 600000 ms (10 minutes).",
    "  -h, --help         Show this help.",
    "",
  ].join("\n"))
}
