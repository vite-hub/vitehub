import { readFileSync } from "node:fs"

import { codemods } from "./registry.ts"

export interface CliOutput {
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const defaultOutput: CliOutput = {
  stdout: text => process.stdout.write(text),
  stderr: text => process.stderr.write(text),
}

function readVersion(): string {
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8")
  return /"version"\s*:\s*"([^"\\]+)"/u.exec(manifest)?.[1] ?? "0.0.0"
}

function helpText(): string {
  const width = Math.max(...codemods.map(codemod => codemod.name.length))
  return [
    "Usage: npx @vite-hub/codemods [dir] [--dry-run] [--nuxt-nightly]",
    "       npx @vite-hub/codemods <codemod> [dir] [--dry-run] [--nuxt-nightly]",
    "",
    "Without a codemod name, it detects every supported module in the app and migrates them all.",
    "",
    "Codemods:",
    ...codemods.map(codemod => `  ${codemod.name.padEnd(width)}  ${codemod.description}`),
    "",
    "Options:",
    "  --dry-run       Print the planned edits and write nothing.",
    "  --nuxt-nightly  Set nuxt to npm:nuxt-nightly@5x in package.json if a planned migration needs vite-hub/nuxt and the app is on a Nuxt version before 4.7.",
    "                  Without it, the command stops without changing project files.",
    "  --version, -v   Show the version.",
    "  --help          Show this list.",
    "",
  ].join("\n")
}

/** Runs the CLI with arguments after the binary name. Returns the exit code. */
export async function runCli(argv: readonly string[], output: CliOutput = defaultOutput): Promise<number> {
  const separator = argv.indexOf("--")
  const beforeSeparator = separator === -1 ? argv : argv.slice(0, separator)
  const afterSeparator = separator === -1 ? [] : argv.slice(separator + 1)
  const flags = beforeSeparator.filter(arg => arg.startsWith("-"))
  const positionals = [...beforeSeparator.filter(arg => !arg.startsWith("-")), ...afterSeparator]
  const unknownFlag = flags.find(flag => !["--dry-run", "--nuxt-nightly", "--help", "-h", "--version", "-v"].includes(flag))
  if (unknownFlag) {
    output.stderr(`Unknown option ${unknownFlag}.\n\n${helpText()}`)
    return 1
  }
  if (flags.includes("--help") || flags.includes("-h")) {
    output.stdout(helpText())
    return 0
  }
  if (flags.includes("--version") || flags.includes("-v")) {
    output.stdout(`${readVersion()}\n`)
    return 0
  }
  const dryRun = flags.includes("--dry-run")
  const nuxtNightly = flags.includes("--nuxt-nightly")
  const [first, ...rest] = positionals
  const single = first !== undefined && (rest.length === 1 || codemods.some(codemod => codemod.name === first))
  const extra = single ? rest.slice(1) : rest
  if (extra.length) {
    output.stderr(`Too many arguments: ${extra.join(" ")}.\n\n${helpText()}`)
    return 1
  }
  const [{ isCodemodError }, { formatDiff, formatReport, runCodemod }] = await Promise.all([
    import("./error-diagnostics.ts"),
    import("./runner.ts"),
  ])
  try {
    if (single) {
      const run = await runCodemod(first, { cwd: rest[0], dryRun, nuxtNightly })
      if (run.dryRun && run.result.edits.length) output.stdout(`${formatDiff(run.result)}\n`)
      output.stdout(formatReport(run))
      return 0
    }
    const { formatMigrationReport, runMigration } = await import("./migrate.ts")
    const migration = await runMigration({ cwd: first, dryRun, nuxtNightly })
    if (migration.dryRun && migration.edits.length) output.stdout(`${formatDiff({ edits: migration.edits })}\n`)
    output.stdout(formatMigrationReport(migration))
    return migration.steps.some(step => step.error) ? 1 : 0
  }
  catch (error) {
    if (isCodemodError(error)) {
      output.stderr(`Error: ${error.message}\n${error.fix ? `Fix: ${error.fix}\n` : ""}`)
      return 1
    }
    output.stderr(`Error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    return 1
  }
}
