/**
 * `vitehub content import`: save each file of a folder as a draft of one collection, through the `content.save`
 * operation of the running app. The id of a draft is the path of its file below the folder, without the extension.
 *
 * A file that has field issues is still saved, as an editor autosave does, and its issues print on its line. A file
 * that the draft already holds is skipped, so a second run changes nothing. A file that cannot be read, parsed, or
 * saved fails the command but does not stop the other files from being processed.
 */
import { readdir, readFile } from "node:fs/promises"
import { extname, join, relative, resolve, sep } from "node:path"

import { normalizeFrontmatter, orderFrontmatter, parseDocumentFile, renderDocumentFile } from "./documents.ts"

import type { ContentCliContext, ContentCliFailure, ContentDevCall } from "./cli.ts"
import type { ContentFieldIssue } from "./documents.ts"
import type { ContentDevPublishResult } from "./results.ts"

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
  const verb = dryRun && entry.outcome === "new" ? "would add" : dryRun && entry.outcome === "changed" ? "would save" : entry.outcome
  const issues = entry.issues?.length ? `  ${entry.issues.length} field ${entry.issues.length === 1 ? "issue" : "issues"}` : ""
  const issueLines = entry.issues?.map(issue => `      ${[issue.field, ...issue.path].filter(segment => segment !== undefined).join(".") || "file"}: ${issue.message}`) ?? []
  return [`  ${verb.padEnd(10)}${entry.id}${issues}${entry.reason ? `: ${entry.reason}` : ""}`, ...issueLines].join("\n")
}

export async function runImport(options: ContentImportOptions, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const writeError = (error: ContentCliFailure) => context.stderr.write(`${error.message}\n${error.fix ? `Fix: ${error.fix}\n` : ""}`)
  const fail = (error: ContentCliFailure) => {
    if (options.json) context.stdout.write(`${JSON.stringify({ error }, null, 2)}\n`)
    else writeError(error)
    return 1
  }
  const schema = await call("schema", { collection: options.collection })
  if (schema.failure) return fail(schema.failure)
  const { fields, format, locales } = schema.result
  const fieldOrder = fields.map(field => field.name)
  const accepted = extensions.get(format) ?? []
  const root = resolve(context.cwd, options.dir)
  let names: string[]
  try {
    const listed = await readdir(root, { recursive: true, withFileTypes: true })
    names = listed.filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
  }
  catch (error) {
    return fail(failure(`Could not read the folder ${options.dir}: ${error instanceof Error ? error.message : String(error)}`))
  }
  const files = names
    .filter(name => accepted.includes(extname(name).toLowerCase()) && !name.split("/").some(part => part.startsWith(".") || part === "node_modules"))
    .sort()
  if (!files.length) return fail(failure(`The folder ${options.dir} has no ${accepted.join(" or ")} file for the ${format} collection ${options.collection}.`))
  const entries: ContentImportEntry[] = []
  const message = options.message === undefined ? {} : { message: options.message }
  const lease = options.overrideLease ? { lease: "override" } : {}
  for (const file of files) {
    const id = file.slice(0, file.length - extname(file).length)
    const entry: ContentImportEntry = { file, id, outcome: "new" }
    entries.push(entry)
    let text: string
    try {
      text = await readFile(join(root, file), "utf8")
    }
    catch (error) {
      Object.assign(entry, { outcome: "failed", reason: `Could not read ${file}: ${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    const parsed = parseDocumentFile(text, format)
    if ("issues" in parsed) {
      Object.assign(entry, { outcome: "failed", reason: `Cannot read as ${format}.`, issues: parsed.issues })
      continue
    }
    const normalized = normalizeFrontmatter(parsed.frontmatter)
    if ("issue" in normalized) {
      Object.assign(entry, { outcome: "failed", reason: normalized.issue })
      continue
    }
    const shown = await call("show", { collection: options.collection, create: true, id })
    if (shown.failure) {
      Object.assign(entry, { outcome: "failed", reason: shown.failure.message })
      continue
    }
    if (shown.result.digest !== null) {
      if (locales) delete normalized.data.derivedFrom
      const rendered = renderDocumentFile(orderFrontmatter(normalized.data, fieldOrder), parsed.body, format)
      if (shown.result.text === text || shown.result.text === rendered) {
        entry.outcome = "unchanged"
        if (shown.result.issues?.length) entry.issues = shown.result.issues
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
  let pullRequest: ContentDevPublishResult["pullRequest"]
  let publishFailure: ContentCliFailure | undefined
  if (options.publish && !options.dryRun && !failed && written) {
    const ids = entries.filter(entry => entry.outcome !== "unchanged").map(entry => entry.id)
    const plan = await call("publish", { collection: options.collection, dryRun: true, ids })
    if (plan.failure) publishFailure = plan.failure
    else if (plan.result.documents.length) {
      const published = await call("publish", { expect: plan.result.documents.map(({ collection, id, digest }) => ({ collection, id, digest: digest ?? null })), ...message })
      if (published.failure) publishFailure = published.failure
      else {
        revision = published.result.revision?.id
        pullRequest = published.result.pullRequest
      }
    }
  }
  const error = publishFailure && { ...publishFailure, message: `Import saved drafts, but publishing failed. ${publishFailure.message}` }
  if (options.json) context.stdout.write(`${JSON.stringify({ collection: options.collection, dryRun: options.dryRun, entries, revision, pullRequest, error }, null, 2)}\n`)
  else {
    context.stdout.write(`${entries.map(entry => line(entry, options.dryRun)).join("\n")}\n`)
    const publishNote = pullRequest
      ? ` Opened pull request #${pullRequest.number} (${pullRequest.url}). The drafts are published when it merges.`
      : revision ? ` Published in revision ${revision}.` : ""
    context.stderr.write(`${options.dryRun ? "Would save" : "Saved"} ${written} ${written === 1 ? "draft" : "drafts"} of ${options.collection}, ${unchanged} unchanged, ${failed} failed.${publishNote}\n`)
    if (error) writeError(error)
  }
  return failed || error ? 1 : 0
}
