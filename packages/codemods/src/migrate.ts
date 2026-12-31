import { existsSync, statSync } from "node:fs"
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { basename, join, relative, resolve } from "node:path"

import { codemods, resolveCodemod } from "./registry.ts"
import { applyEdit, checkEditPath, editLabel } from "./runner.ts"
import { withDetectCache } from "./shared/detect.ts"
import { findNuxtConfigName, readNuxtConfig } from "./shared/nuxt-config.ts"
import { nodeVersionNote } from "./shared/node-version.ts"
import { planNitro3 } from "./shared/nuxt-version.ts"
import { codemodError, isCodemodError } from "./error-diagnostics.ts"

import type { Codemod, CodemodResult, Detection, FileEdit, FollowUp } from "./types.ts"

export interface RunMigrationOptions {
  /** Project directory. Defaults to `process.cwd()`. */
  cwd?: string
  /** Plan the edits and write nothing. */
  dryRun?: boolean
  /** The codemods to detect and run, in order. Defaults to every codemod. */
  codemods?: readonly Codemod[]
  /** On a Nuxt version before 4.7, set `nuxt` to `npm:nuxt-nightly@5x` in package.json instead of stopping. */
  nuxtNightly?: boolean
}

/** One codemod that the migration ran. It has a `result` or an `error`. */
export interface MigrationStep {
  codemod: Codemod
  detection: Detection
  result?: CodemodResult
  /** Why the codemod could not migrate. Its edits are not applied. */
  error?: string
  /** How to fix the problem before retrying the codemod. */
  fix?: string
}

export interface Migration {
  cwd: string
  dryRun: boolean
  steps: MigrationStep[]
  /** The combined edits of every step that succeeded, against the files as they were before the migration. */
  edits: FileEdit[]
  /** Facts about the migration that no codemod owns, such as the `nitro` package that it added on Nuxt 4.7. */
  notes: string[]
  /** Names of the codemods that the migration checked. */
  supported: string[]
}

const skippedFolders = new Set([".cache", ".data", ".git", ".netlify", ".nuxt", ".output", ".turbo", ".vercel", ".wrangler", "node_modules"])
const skippedRootFolders = new Set(["coverage", "dist", "public", "static"])

/** Scratch directory prefix inside the project, so packages and the lockfile resolve as they do from the project. */
export const scratchFolder = ".vitehub-migrate"

/** Lists every codemod of `candidates` that applies to the project, in their order. */
export async function detectCodemods(cwd: string, candidates: readonly Codemod[] = codemods): Promise<Array<{ codemod: Codemod, detection: Detection }>> {
  const results = await withDetectCache(() => Promise.all(candidates.map(async codemod => ({ codemod, detection: await codemod.detect({ cwd }) }))))
  return results.flatMap(entry => entry.detection ? [{ codemod: entry.codemod, detection: entry.detection }] : [])
}

async function readOptional(path: string): Promise<string | undefined> {
  return existsSync(path) ? readFile(path, "utf8") : undefined
}

/**
 * Detects every supported module in the project and runs its codemod. The codemods run one after another on a
 * scratch copy, so each one sees the edits of the ones before it. A codemod that fails adds an error and changes
 * nothing; the others still run. Writes the combined edits unless `dryRun` is set. When a successful plan adds
 * `vite-hub/nuxt`, it adds `nitro` to package.json on Nuxt 4.7, and throws `CODEMODS_NUXT_UNSUPPORTED` before it
 * changes project files on a Nuxt version before 4.7, unless `nuxtNightly` is set.
 */
export async function runMigration(options: RunMigrationOptions = {}): Promise<Migration> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const dryRun = options.dryRun ?? false
  const target = statSync(cwd, { throwIfNoEntry: false })
  if (!target) throw codemodError(`Cannot find the directory ${cwd}.`)
  if (!target.isDirectory()) throw codemodError(`${cwd} is not a directory. Pass the app directory.`)
  const candidates = options.codemods ?? codemods
  const supported = candidates.map(codemod => codemod.name)
  const found = await detectCodemods(cwd, candidates)
  const nodeNote = nodeVersionNote()
  const notes = nodeNote ? [nodeNote] : []
  const initialDetections = new Map(found.map(({ codemod, detection }) => [codemod, detection]))
  const steps: MigrationStep[] = []
  if (!found.length) {
    if (findNuxtConfigName(cwd)) await readNuxtConfig(cwd)
    else if (!existsSync(join(cwd, "package.json"))) throw codemodError(`Cannot find package.json or nuxt.config in ${cwd}. Pass the app directory as the first argument.`)
    return { cwd, dryRun, steps, edits: [], notes, supported }
  }
  const singleMatch = found.length === 1 ? found[0] : undefined
  const singleIndex = singleMatch ? candidates.indexOf(singleMatch.codemod) : -1
  const canSkipScratch = singleMatch !== undefined && !candidates.slice(singleIndex + 1).some(codemod => codemod.detectAfterEdits)
  if (canSkipScratch) {
    const { codemod: entry, detection } = singleMatch
    const codemod = await resolveCodemod(entry)
    let result: CodemodResult
    const checkedDirs = new Set<string>()
    try {
      result = await codemod.run({ cwd })
      for (const edit of result.edits) await checkEditPath(cwd, edit.path, checkedDirs)
      steps.push({ codemod, detection, result })
    }
    catch (error) {
      if (!isCodemodError(error)) throw error
      const step: MigrationStep = { codemod, detection, error: error.message }
      if (error.fix) step.fix = error.fix
      steps.push(step)
      return { cwd, dryRun, steps, edits: [], notes, supported }
    }
    let edits = result.edits
    const nitro3 = result.requiresNitro3 ? await planNitro3(cwd, [codemod.name], options.nuxtNightly ?? false) : undefined
    if (nitro3) {
      const path = "package.json"
      await checkEditPath(cwd, path, checkedDirs)
      const existing = edits.find(edit => edit.path === path && edit.after !== null)
      if (existing && existing.after !== null) {
        edits = edits.map(edit => edit === existing ? { ...edit, after: nitro3.update(existing.after!) } : edit)
      }
      else {
        const manifest = await readFile(join(cwd, path), "utf8")
        edits = [...edits, { path, before: manifest, after: nitro3.update(manifest) }]
      }
      notes.push(nitro3.note)
    }
    const changed = edits.filter(edit => edit.after !== (edit.before ?? null)).sort((left, right) => left.path.localeCompare(right.path))
    if (!dryRun) for (const edit of changed) await applyEdit(cwd, edit)
    return { cwd, dryRun, steps, edits: changed, notes, supported }
  }
  const touched = new Set<string>()
  const scratch = await mkdtemp(join(cwd, `${scratchFolder}-`))
  try {
    for (const entry of await readdir(cwd)) {
      if (skippedRootFolders.has(entry) || skippedFolders.has(entry) || entry === scratchFolder || entry.startsWith(`${scratchFolder}-`)) continue
      await cp(join(cwd, entry), join(scratch, entry), { recursive: true, filter: source => !skippedFolders.has(basename(source)) })
    }
    const unscratch = (text: string) => text.replaceAll(scratch, cwd)
    for (const codemod of candidates) {
      const detection = codemod.detectAfterEdits && touched.size
        ? await codemod.detect({ cwd: scratch, dependencyRoot: cwd })
        : initialDetections.get(codemod)
      if (!detection) continue
      const resolved = await resolveCodemod(codemod)
      try {
        const planned = await resolved.run({ cwd: scratch, dependencyRoot: cwd })
        const result: CodemodResult = {
          ...planned,
          summary: unscratch(planned.summary),
          followUps: planned.followUps.map(followUp => ({ ...followUp, message: unscratch(followUp.message) })),
          notes: planned.notes.map(unscratch),
          nextSteps: planned.nextSteps.map(unscratch),
        }
        const checkedDirs = new Set<string>()
        for (const edit of result.edits) await checkEditPath(scratch, edit.path, checkedDirs)
        for (const edit of result.edits) {
          await applyEdit(scratch, edit)
          touched.add(edit.path)
        }
        steps.push({ codemod: resolved, detection: { reason: unscratch(detection.reason) }, result })
      }
      catch (error) {
        if (!isCodemodError(error)) throw error
        const step: MigrationStep = { codemod: resolved, detection, error: unscratch(error.message) }
        if (error.fix) step.fix = unscratch(error.fix)
        steps.push(step)
      }
    }
    const needsNitro3 = steps.filter(({ result }) => result?.requiresNitro3).map(({ codemod }) => codemod.name)
    const nitro3 = needsNitro3.length ? await planNitro3(cwd, needsNitro3, options.nuxtNightly ?? false) : undefined
    if (nitro3) {
      const path = "package.json"
      await checkEditPath(scratch, path)
      const manifest = await readFile(join(scratch, path), "utf8")
      await applyEdit(scratch, { path, before: manifest, after: nitro3.update(manifest) })
      touched.add(path)
      notes.push(nitro3.note)
    }
    const edits: FileEdit[] = []
    for (const path of [...touched].sort()) {
      const before = await readOptional(join(cwd, path))
      const after = (await readOptional(join(scratch, path))) ?? null
      if (after !== (before ?? null)) edits.push({ path, before, after })
    }
    if (!dryRun) for (const edit of edits) await applyEdit(cwd, edit)
    return { cwd, dryRun, steps, edits, notes, supported }
  }
  finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

function formatLocation(followUp: FollowUp): string {
  if (!followUp.file) return ""
  return followUp.line ? `${followUp.file}:${followUp.line} ` : `${followUp.file} `
}

/**
 * Formats the report that ends a migration: what each codemod did, what it could not do, and what to run next.
 * `nextSteps` adds steps of the caller after those of the codemods, when the migration changed files.
 */
export function formatMigrationReport(migration: Migration, nextSteps: readonly string[] = []): string {
  const { steps, edits, dryRun } = migration
  const lines: string[] = []
  if (!steps.length) {
    lines.push(`Nothing to migrate in ${migration.cwd}. No codemod applies.`, `Checked: ${migration.supported.join(", ")}.`)
  }
  else {
    const failed = steps.filter(step => step.error).length
    lines.push(`${steps.length} codemod${steps.length === 1 ? " applies" : "s apply"} to ${relative(process.cwd(), migration.cwd) || "."}: migrated ${steps.length - failed}, could not migrate ${failed}.`)
  }
  if (dryRun) lines.push("Dry run: no files were written.")
  for (const step of steps) {
    lines.push("", `${step.codemod.name} (${step.detection.reason})`)
    lines.push(step.result ? `  ${step.result.summary}` : `  Not migrated: ${step.error}`)
    if (step.fix) lines.push(`  Fix: ${step.fix}`)
  }
  if (steps.length) {
    lines.push("", `${dryRun ? "Files to change" : "Files changed"} (${edits.length}):`)
    for (const edit of edits) lines.push(`  ${edit.path}${editLabel(edit)}`)
    if (!edits.length) lines.push("  none")
  }
  const followUps = steps.flatMap(step => (step.result?.followUps ?? []).map(followUp => ({ name: step.codemod.name, followUp })))
  if (steps.some(step => step.result)) {
    lines.push("", `Manual follow-ups (${followUps.length}):`)
    followUps.forEach(({ name, followUp }, index) => lines.push(`  ${index + 1}. [${name}] ${formatLocation(followUp)}${followUp.message}`))
    if (!followUps.length) lines.push("  none")
  }
  const notes = [...migration.notes, ...steps.flatMap(step => (step.result?.notes ?? []).map(note => `[${step.codemod.name}] ${note}`))]
  if (notes.length) {
    lines.push("", "Notes:")
    for (const note of notes) lines.push(`  - ${note}`)
  }
  const allNextSteps = [...new Set([...steps.flatMap(step => step.result?.nextSteps ?? []), ...edits.length ? nextSteps : []])]
  if (allNextSteps.length) {
    lines.push("", "Next steps:")
    for (const step of allNextSteps) lines.push(`  - ${step}`)
  }
  return `${lines.join("\n")}\n`
}
