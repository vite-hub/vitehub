/**
 * `vitehub content import`: save each file of a folder as a draft of one collection, through the `content.save`
 * operation of the running app. The id of a draft is the path of its file below the folder, without the extension.
 *
 * A file that has field issues is still saved, as an editor autosave does, and its issues print on its line. A file
 * that the draft already holds is skipped, so a second run changes nothing. Only a failed write fails the command.
 */
import { readdir, readFile } from "node:fs/promises"
import { extname, join, resolve } from "node:path"

import { parseDocumentFile, renderDocumentFile } from "./documents.ts"

import type { ContentCliContext, ContentDevCall } from "./cli.ts"
import type { ContentFieldIssue } from "./documents.ts"

export interface ContentImportOptions {
  collection: string
  dir: string
  dryRun: boolean
  json: boolean
  message?: string
  overrideLease: boolean
  publish: boolean
}

export interface ContentImportEntry {
  file: string
  id: string
  issues?: ContentFieldIssue[]
  /** `new` and `changed` files are saved. `unchanged` files already match the draft. */
  outcome: "changed" | "failed" | "new" | "unchanged"
  reason?: string
}

const extensions = new Map([["json", [".json"]], ["markdown", [".md", ".markdown"]], ["yaml", [".yaml", ".yml"]]])

function failure(message: string): { code: string, message: string } {
  return { code: "CONTENT_R0069", message }
}

function line(entry: ContentImportEntry, dryRun: boolean): string {
  const verb = dryRun && entry.outcome !== "unchanged" ? `would ${entry.outcome === "new" ? "add" : "save"}` : entry.outcome
  const issues = entry.issues?.length ? `  ${entry.issues.length} field ${entry.issues.length === 1 ? "issue" : "issues"}` : ""
  const issueLines = entry.issues?.map(issue => `      ${[issue.field, ...issue.path].filter(segment => segment !== undefined).join(".") || "file"}: ${issue.message}`) ?? []
  return [`  ${verb.padEnd(10)}${entry.id}${issues}${entry.reason ? `: ${entry.reason}` : ""}`, ...issueLines].join("\n")
}

export async function runImport(options: ContentImportOptions, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const fail = (error: { code?: string, message: string, fix?: string }) => {
    if (options.json) context.stdout.write(`${JSON.stringify({ error }, null, 2)}\n`)
    else context.stderr.write(`${error.message}\n${error.fix ? `Fix: ${error.fix}\n` : ""}`)
    return 1
  }
  const schema = await call("schema", { collection: options.collection })
  if (schema.failure) return fail(schema.failure)
  const accepted = extensions.get(schema.result.format) ?? []
  const root = resolve(context.cwd, options.dir)
  let names: string[]
  try {
    names = await readdir(root, { recursive: true })
  }
  catch (error) {
    return fail(failure(`Could not read the folder ${options.dir}: ${error instanceof Error ? error.message : String(error)}`))
  }
  const files = names
    .flatMap(name => accepted.includes(extname(name).toLowerCase()) && !name.split(/[\\/]/).some(part => part.startsWith(".") || part === "node_modules") ? [name.split("\\").join("/")] : [])
    .sort()
  if (!files.length) return fail(failure(`The folder ${options.dir} has no ${accepted.join(" or ")} file for the ${schema.result.format} collection ${options.collection}.`))
  const entries: ContentImportEntry[] = []
  const message = options.message === undefined ? {} : { message: options.message }
  const lease = options.overrideLease ? { lease: "override" } : {}
  for (const file of files) {
    const id = file.slice(0, file.length - extname(file).length)
    const entry: ContentImportEntry = { file, id, outcome: "new" }
    entries.push(entry)
    const text = await readFile(join(root, file), "utf8")
    const shown = await call("show", { collection: options.collection, create: true, id })
    if (shown.failure) {
      Object.assign(entry, { outcome: "failed", reason: shown.failure.message })
      continue
    }
    const parsed = parseDocumentFile(text, schema.result.format)
    const rendered = "frontmatter" in parsed ? renderDocumentFile(parsed.frontmatter, parsed.body, schema.result.format) : undefined
    if (shown.result.digest !== null) {
      if (shown.result.text === text || shown.result.text === rendered) {
        entry.outcome = "unchanged"
        continue
      }
      entry.outcome = "changed"
    }
    if (options.dryRun) continue
    const saved = await call("save", { collection: options.collection, id, ifDigest: shown.result.digest, text, ...message, ...lease })
    if (saved.failure) Object.assign(entry, { outcome: "failed", reason: saved.failure.message })
    else if (saved.result.issues?.length) entry.issues = saved.result.issues
  }
  const failed = entries.filter(entry => entry.outcome === "failed").length
  const written = entries.filter(entry => entry.outcome === "new" || entry.outcome === "changed").length
  const unchanged = entries.filter(entry => entry.outcome === "unchanged").length
  let revision: string | undefined
  if (options.publish && !options.dryRun && !failed && written) {
    const ids = entries.filter(entry => entry.outcome !== "unchanged").map(entry => entry.id)
    const plan = await call("publish", { collection: options.collection, dryRun: true, ids })
    if (plan.failure) return fail(plan.failure)
    const published = await call("publish", { expect: plan.result.documents.map(({ collection, id, digest }) => ({ collection, id, digest: digest ?? null })), ...message })
    if (published.failure) return fail({ ...published.failure, message: `Imported ${written} drafts, but publishing failed. ${published.failure.message}` })
    revision = published.result.revision?.id
  }
  if (options.json) context.stdout.write(`${JSON.stringify({ collection: options.collection, dryRun: options.dryRun, entries, ...revision ? { revision } : {} }, null, 2)}\n`)
  else {
    context.stdout.write(`${entries.map(entry => line(entry, options.dryRun)).join("\n")}\n`)
    context.stderr.write(`${options.dryRun ? "Would save" : "Saved"} ${written} ${written === 1 ? "draft" : "drafts"} of ${options.collection}, ${unchanged} unchanged, ${failed} failed.${revision ? ` Published in revision ${revision}.` : ""}\n`)
  }
  return failed ? 1 : 0
}
