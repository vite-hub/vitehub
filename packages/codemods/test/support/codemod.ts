import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect } from "vitest"

import { formatReport, runCli, runCodemod } from "../../src/index.ts"
import { withVersionPlaceholder } from "../fixture-version.ts"
import { fixturesDir } from "./temp.ts"

import type { CodemodResult, CodemodRun } from "../../src/index.ts"

export async function cli(args: string[]): Promise<{ code: number, stdout: string, stderr: string }> {
  let stdout = ""
  let stderr = ""
  const code = await runCli(args, { stdout: text => stdout += text, stderr: text => stderr += text })
  return { code, stdout, stderr }
}

export function editAfter(source: CodemodRun | CodemodResult, path: string): string | null | undefined {
  const edits = "result" in source ? source.result.edits : source.edits
  return edits.find(edit => edit.path === path)?.after
}

export async function dryRun(codemod: string, cwd: string) {
  const run = await runCodemod(codemod, { cwd, dryRun: true })
  return { cwd, run, result: run.result, after: (path: string) => editAfter(run, path) }
}

export async function expectFixtureSnapshot(
  codemod: string,
  fixture = codemod,
  options?: { deletedSnapshot?: string, versionPlaceholder?: boolean },
): Promise<CodemodRun> {
  const input = join(fixturesDir, fixture, "input")
  const output = join(fixturesDir, fixture, "output")
  const run = await runCodemod(codemod, { cwd: input, dryRun: true })
  const format = options?.versionPlaceholder === false ? (text: string | null) => text : withVersionPlaceholder
  for (const edit of run.result.edits) {
    if (edit.before === undefined) expect(existsSync(join(input, edit.path))).toBe(false)
    else expect(edit.before).toBe(await readFile(join(input, edit.path), "utf8"))
    if (edit.after !== null || options?.deletedSnapshot !== undefined) {
      await expect(format(edit.after ?? options?.deletedSnapshot ?? null)).toMatchFileSnapshot(join(output, edit.path))
    }
  }
  await expect(formatReport(run)).toMatchFileSnapshot(join(output, "report.txt"))
  return run
}
