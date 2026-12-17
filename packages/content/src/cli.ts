import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"

import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff"

import { findViteHubDevServerUrl, hasCliJsonFlag, readCliCommandArgs, readCliOptionValue } from "@vite-hub/internal/cli"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { callOperationFromCli } from "@vite-hub/internal/operations"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentPreviewComment, postContentPreviewComment } from "./preview-comment.ts"
import { renderContentSitemap } from "./sitemap.ts"

import type { ViteHubCliConsoleRoute, ViteHubCliContext, ViteHubCliContributor, ViteHubCliStreams } from "@vite-hub/internal/cli"
import type { Failure } from "@vite-hub/internal/operations"
import type { JsonSchema } from "comark-content"
import type { ContentCheckResult } from "./check.ts"
import type { ContentDocumentStatus, ContentRef } from "./collections-types.ts"
import type { ContentFieldIssue } from "./documents.ts"
import type { ContentSchedule, ContentScheduleStatus } from "./schedules.ts"
import type { ContentSourceHead } from "./source-heads.ts"
import type {
  ContentDevCollectionsResult,
  ContentDevDiffResult,
  ContentDevHeadResult,
  ContentDevListResult,
  ContentDevPreviewsResult,
  ContentDevPublishResult,
  ContentDevRemoveResult,
  ContentDevRenameResult,
  ContentDevRevisionsResult,
  ContentDevSaveResult,
  ContentDevSchemaResult,
  ContentDevSchedulesResult,
  ContentDevShareResult,
  ContentDevShowResult,
  ContentDevSitemapResult,
  ContentDevStatusResult,
  ContentDevUnscheduleResult,
} from "./results.ts"

export type ContentCliContext = Pick<ViteHubCliContext, "consoleRoute" | "cwd" | "env" | "fetch" | "rootDir"> & ViteHubCliStreams

export interface ContentCliOptions {
  /** Ask the user to confirm a publish or schedule. Defaults to a prompt on an interactive terminal; without one, `--yes` is required. */
  confirm?: (question: string) => Promise<boolean>
  /**
   * Open a file in an editor and resolve when the user closes it. Defaults to `$VISUAL` or `$EDITOR` (else `vi`) on an
   * interactive terminal; without one, `edit` needs `--file`.
   */
  editor?: (file: string) => Promise<void>
  fetch?: typeof fetch
}

type ContentCliOption =
  | "at" | "collection" | "cursor" | "dir" | "dry-run" | "file" | "id" | "if-digest" | "ignore" | "limit" | "max-age" | "media"
  | "message" | "override-lease" | "page-url" | "post" | "pr" | "publish" | "ref" | "revision" | "schema" | "search" | "sha" | "site"
  | "status" | "title-template" | "xml" | "yes"

type ContentCliCommandName =
  | "collections" | "list" | "get" | "status" | "diff" | "share" | "revisions" | "edit" | "delete" | "rename" | "restore"
  | "publish" | "schedule" | "scheduled" | "unschedule" | "sitemap" | "schema" | "previews" | "head" | "advance" | "pin" | "unpin"
  | "check" | "infer" | "import" | "export" | "load"

interface ContentCliCommand {
  description: string
  name: ContentCliCommandName
  options: readonly ContentCliOption[]
  positionals: readonly string[]
}

interface ParsedContentArgs {
  action?: string
  at?: string
  collection?: string
  cursor?: string
  dir?: string
  dryRun: boolean
  file?: string
  help: boolean
  id?: string
  ids?: string[]
  ifDigest?: string
  ignore?: string[]
  media?: string[]
  json: boolean
  limit?: number
  maxAge?: number
  message?: string
  overrideLease: boolean
  pageUrl?: string
  pattern?: string
  post: boolean
  pr?: number
  publish: boolean
  ref?: ContentRef
  revision?: string
  schedule?: string
  schema?: string
  search?: string
  sha?: string
  site?: string
  source?: string
  status?: ContentScheduleStatus
  timeout?: number
  titleTemplate?: string
  to?: string
  url: string
  xml: boolean
  yes: boolean
}

export interface ContentCliFailure {
  code?: string
  details?: unknown
  fix?: string
  message: string
}

export function contentCliFailure({ code, details, fix, why }: Failure): ContentCliFailure {
  return { code, message: why, ...(details === undefined ? {} : { details }), ...(fix ? { fix } : {}) }
}

const usageError = (message: string) => contentErrorDiagnostics.CONTENT_R0014({ message })
const contentDevTargetErrors = {
  invalidInlineTimeout: usageError,
  invalidTimeout: usageError,
  missingValue: usageError,
  unknownOption: usageError,
}

const contentCommands: readonly ContentCliCommand[] = [
  { description: "List collections and singletons with their fields and document counts.", name: "collections", options: [], positionals: [] },
  { description: "Show a collection's fields, paths, format, URL pattern, and Comark components with their props. --json also prints the JSON Schema.", name: "schema", options: [], positionals: ["collection"] },
  { description: "List the documents of a collection with their state, title, and field issues. Reads the draft unless --ref published.", name: "list", options: ["ref", "search", "limit", "cursor"], positionals: ["collection"] },
  { description: "Print the stored file of one document, frontmatter included, and its field issues. Omit the id for a singleton.", name: "get", options: ["ref"], positionals: ["collection", "id?"] },
  { description: "Show whether each document is draft, published, changed, or deleted, with field issues and schedules.", name: "status", options: [], positionals: ["collection?", "id?"] },
  { description: "Print a unified diff of one document from published to draft, frontmatter included. Omit the id for a singleton.", name: "diff", options: [], positionals: ["collection", "id?"] },
  { description: "Print a token-free link to the draft of one document. It opens the draft on the page of the document for a person who is signed in to the Console. The person who opens it must have draft read access. Omit the id for a singleton.", name: "share", options: [], positionals: ["collection", "id?"] },
  { description: "List the revisions that saved, removed, restored, or published one document, newest first.", name: "revisions", options: ["ref", "limit", "cursor"], positionals: ["collection", "id?"] },
  { description: "Edit the draft of one document in $EDITOR, or save it from --file. Fails while someone else holds the edit lease, unless --override-lease.", name: "edit", options: ["file", "if-digest", "message", "override-lease"], positionals: ["collection", "id?"] },
  { description: "Delete one document from the draft. The next publish deletes it from the site. Asks for confirmation unless --yes. Fails while someone else holds the edit lease, unless --override-lease.", name: "delete", options: ["message", "override-lease", "yes"], positionals: ["collection", "id?"] },
  { description: "Move one document and its translations to a new id on the draft, pinned to the draft you read. The site keeps the old URL until the next publish. Fails when the new id exists or a schedule for the old id is pending.", name: "rename", options: ["message", "override-lease"], positionals: ["collection", "id", "to"] },
  { description: "Save the version of one document from an earlier revision as its draft. Publishes nothing. Fails while someone else holds the edit lease, unless --override-lease.", name: "restore", options: ["revision", "message", "override-lease"], positionals: ["collection", "id?"] },
  { description: "Publish the listed draft documents in one revision, pinned to the digests shown. Asks for confirmation unless --yes. A draft saved after the list fails the publish.", name: "publish", options: ["collection", "id", "message", "dry-run", "yes"], positionals: [] },
  { description: "Publish the listed source-locale drafts at a later time, pinned to the digests shown. A Schedule Definition that calls content.publishDue() runs it.", name: "schedule", options: ["at", "collection", "id", "message", "dry-run", "yes"], positionals: [] },
  { description: "List pending, overdue, and failed schedules, earliest first.", name: "scheduled", options: ["status"], positionals: ["collection?", "id?"] },
  { description: "Cancel a pending schedule, or dismiss a failed one.", name: "unschedule", options: [], positionals: ["schedule"] },
  { description: "Print the sitemap URLs of published documents of collections, and documents of Sources, with a url.", name: "sitemap", options: ["site", "xml"], positionals: [] },
  { description: "Print the Markdown comment with the /pr/<number> preview link of each page that a pull request adds or changes, signed when the pull request is private. --post creates or updates that one comment on GitHub with VITEHUB_GITHUB_TOKEN.", name: "previews", options: ["pr", "post", "site", "max-age"], positionals: ["action"] },
  { description: "Show the commit that each github() Source serves, the rejected commit, the last webhook delivery, and what holds the head back.", name: "head", options: [], positionals: ["source?"] },
  { description: "Move the head of a github() Source to the latest commit of its branch when every document parses and `content check` finds no error. Exits 1 when the head is held back.", name: "advance", options: [], positionals: ["source?"] },
  { description: "Serve one full commit SHA of a github() Source until unpin, for example to roll back. The commit must parse and pass the check.", name: "pin", options: [], positionals: ["sha", "source?"] },
  { description: "Remove the pin of a github() Source and move its head to the latest valid commit of its branch.", name: "unpin", options: [], positionals: ["source?"] },
  { description: "Check documents for frontmatter that does not match the schema, links to missing pages or headings, and title and description rules. Without a Source name it also checks each document of each collection on --ref (default published) against its fields, and warns about references with no target. With --dir it checks a folder without a running app. Exits 1 on errors.", name: "check", options: ["ref", "sha", "dir", "page-url", "schema", "site", "ignore", "title-template"], positionals: ["source?"] },
  { description: "Read the frontmatter of existing files and print the documents() call that describes them, with each field's type and whether it is optional. --json also lists the files that disagree on a type. It writes no file and needs no running app.", name: "infer", options: [], positionals: ["pattern"] },
  { description: "Save each Markdown, JSON, or YAML file of a folder as a draft of a collection. The id is the file path below the folder, without the extension. A file with field issues is still saved. A file that the draft already holds is skipped. Exits 1 when a write fails.", name: "import", options: ["dry-run", "publish", "message", "override-lease"], positionals: ["collection", "dir"] },
  { description: "Export one published revision and its referenced Blob files to a new archive.", name: "export", options: ["media"], positionals: ["file"] },
  { description: "Check an archive against this app. Pass --yes to copy missing files and publish missing documents.", name: "load", options: ["media", "yes"], positionals: ["file"] },
]

const optionUsage: Record<ContentCliOption, string> = {
  "at": "--at <time>",
  "collection": "[--collection <name>]",
  "cursor": "[--cursor <cursor>]",
  "dir": "[--dir <folder>]",
  "dry-run": "[--dry-run]",
  "file": "[--file <path>|-]",
  "id": "[--id <id>...]",
  "if-digest": "[--if-digest <digest>]",
  "media": "[--media <store:path>...]",
  "ignore": "[--ignore <path>...]",
  "limit": "[--limit <n>]",
  "max-age": "[--max-age <seconds>]",
  "message": "[--message <text>]",
  "override-lease": "[--override-lease]",
  "page-url": "[--page-url <pattern>]",
  "post": "[--post]",
  "pr": "--pr <number>",
  "publish": "[--publish]",
  "ref": "[--ref draft|published]",
  "revision": "--revision <id>",
  "schema": "[--schema <file>]",
  "search": "[--search <text>]",
  "sha": "[--sha <sha>]",
  "site": "[--site <url>]",
  "status": "[--status pending|overdue|failed]",
  "title-template": "[--title-template <pattern>]",
  "xml": "[--xml]",
  "yes": "[--yes]",
}

const optionHelp: Record<ContentCliOption, string> = {
  "at": "  --at <time>          When to publish: an ISO timestamp with a time zone, such as 2026-10-20T09:00:00+02:00.",
  "collection": "  --collection <name>  Select one collection. Omit it to select every collection.",
  "cursor": "  --cursor <cursor>    Continue after this cursor. The command prints the next cursor.",
  "dir": "  --dir <folder>       Check this folder of the working tree as one Source, without a running app. For CI.",
  "dry-run": "  --dry-run            List the changes, with each draft digest and field issue count, and change nothing.",
  "file": "  --file <path>        Save this file as the draft instead of opening an editor. `-` reads standard input.",
  "id": "  --id <id>            Select only this document of --collection. Repeatable.",
  "if-digest": "  --if-digest <digest> Save only if the draft still has this digest, as `get --json` prints it.",
  "media": "  --media <store:path> Allow a referenced Blob file or folder (trailing /), such as default:covers/. Repeatable.",
  "ignore": "  --ignore <path>      With --dir: a link target that another route serves, such as /docs/*/diagnostics/**. Repeatable.",
  "limit": "  --limit <n>          Show at most n entries. Defaults to 20 for revisions and 50 for list. Maximum 100.",
  "max-age": "  --max-age <seconds>  How long signed links work: 3600 (one hour) by default, 86400 at most.",
  "message": "  --message <text>     Revision message.",
  "override-lease": "  --override-lease     Write even while another session holds the edit lease of the document.",
  "page-url": "  --page-url <pattern> With --dir: the page URL of each document, such as /blog/:id. Defaults to the document path.",
  "post": "  --post               Create or update the comment on GitHub with VITEHUB_GITHUB_TOKEN instead of printing it.",
  "pr": "  --pr <number>        The pull request of the github() Source that previews read.",
  "publish": "  --publish            Publish the imported drafts in one revision after the import.",
  "ref": "  --ref <ref>          `draft` or `published`. Defaults to `draft`, and to `published` for check. For revisions, `draft` lists saves and `published` publishes.",
  "revision": "  --revision <id>      The revision to restore from, as `vitehub content revisions` lists it.",
  "schema": "  --schema <file>      With --dir: a JSON Schema file that the frontmatter must match.",
  "search": "  --search <text>      Only documents whose search fields contain the text.",
  "sha": "  --sha <sha>          Check this full commit SHA of a github() Source, or of the collections on the GitHub store when the app has no github() Source.",
  "site": "  --site <url>         Public origin of the URLs. Defaults to defineContent({ seo: { site } }).",
  "status": "  --status <status>    Only pending, overdue, or failed schedules.",
  "title-template": "  --title-template <p> With --dir: the <title> pattern of the site, such as \"%s · ViteHub\", for the title length rule.",
  "xml": "  --xml                Print the sitemap XML that /sitemap.xml serves.",
  "yes": "  --yes, -y            Do it without asking for confirmation.",
}

const booleanOptions = Object.entries({ "dry-run": "dryRun", "override-lease": "overrideLease", "post": "post", "publish": "publish", "xml": "xml", "yes": "yes" } as const)
const valueOptions = ["at", "collection", "cursor", "dir", "file", "id", "if-digest", "ignore", "limit", "max-age", "media", "message", "page-url", "pr", "ref", "revision", "schema", "search", "sha", "site", "status", "title-template"] as const

function commandUsage(command: ContentCliCommand): string {
  const positionals = command.positionals.map(name => name.endsWith("?") ? ` [${name.slice(0, -1)}]` : ` <${name}>`).join("")
  const options = command.options.map(option => ` ${optionUsage[option]}`).join("")
  return `vitehub content ${command.name}${positionals}${options} [--json] [--url <url>]`
}

function writeUsage(command: ContentCliCommand, stream: ViteHubCliStreams["stdout"]): void {
  stream.write([
    `Usage: ${commandUsage(command)}`,
    "",
    command.description,
    "The command runs the content.* operation of the running app, so it reads and writes the same Workspace Store",
    "as the app. Without --url it calls the dev server. With --url it calls a deployed app.",
    command.name === "export" || command.name === "load"
      ? "Use vitehub login for a linked app. An explicit private key signs as the CLI without a member."
      : "Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> to sign the calls.",
    ...command.name === "check" ? ["With --dir, check reads a folder instead and needs no running app."] : command.name === "infer" ? ["infer reads files of the working folder and needs no running app."] : [],
    "",
    "Options:",
    ...command.options.map(option => optionHelp[option]),
    "  --json               Print JSON.",
    "  --url <url>          Dev server or deployed app URL. Defaults to the dev server of this project (.vitehub/dev-server.json).",
    "  --timeout <ms>       Request timeout.",
    "  -h, --help           Show this help.",
    "",
  ].join("\n"))
}

function parseLimit(value: string): number {
  const limit = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw usageError("--limit must be an integer from 1 to 100.")
  return limit
}

function setValueOption(parsed: ParsedContentArgs, option: typeof valueOptions[number], value: string): void {
  switch (option) {
    case "id":
      (parsed.ids ??= []).push(value)
      return
    case "limit":
      parsed.limit = parseLimit(value)
      return
    case "pr":
      if (!/^[1-9]\d{0,8}$/.test(value)) throw usageError("--pr must be a pull request number, such as 12.")
      parsed.pr = Number(value)
      return
    case "max-age":
      if (!/^\d+$/.test(value) || Number(value) < 60 || Number(value) > 86_400) throw usageError("--max-age must be whole seconds from 60 to 86400.")
      parsed.maxAge = Number(value)
      return
    case "ref":
      if (value !== "draft" && value !== "published") throw usageError("--ref must be draft or published.")
      parsed.ref = value
      return
    case "status":
      if (value !== "pending" && value !== "overdue" && value !== "failed") throw usageError("--status must be pending, overdue, or failed.")
      parsed.status = value
      return
    case "if-digest":
      parsed.ifDigest = value
      return
    case "media":
    case "ignore":
      (parsed[option] ??= []).push(value)
      return
    case "page-url":
      parsed.pageUrl = value
      return
    case "title-template":
      parsed.titleTemplate = value
      return
    default:
      parsed[option] = value
  }
}

function parseArgs(command: ContentCliCommand, args: readonly string[]): ParsedContentArgs {
  const parsed: ParsedContentArgs = { dryRun: false, help: false, json: false, overrideLease: false, post: false, publish: false, url: "", xml: false, yes: false }
  const positionals: string[] = []
  readCliCommandArgs(args, parsed, contentDevTargetErrors, (arg, index) => {
    if (arg === "-") {
      positionals.push(arg)
      return 0
    }
    const flag = arg === "-y" ? "--yes" : arg
    for (const [option, field] of booleanOptions) {
      if (flag !== `--${option}` || !command.options.some(name => name === option)) continue
      parsed[field] = true
      return 0
    }
    for (const option of valueOptions) {
      if (!command.options.includes(option)) continue
      const read = readCliOptionValue(args, index, option, usageError)
      if (!read) continue
      if (!read.value) throw usageError(`--${option} needs a nonempty value.`)
      setValueOption(parsed, option, read.value)
      return read.consumed
    }
  }, arg => positionals.push(arg))
  if (positionals.length > command.positionals.length) throw usageError(`Unexpected argument: ${positionals[command.positionals.length]}.`)
  command.positionals.forEach((name, index) => {
    const value = positionals[index]
    if (value === undefined) {
      if (!name.endsWith("?") && !parsed.help) throw usageError(`Missing ${name}.`)
      return
    }
    if (name.startsWith("collection")) parsed.collection = value
    else if (name === "schedule") parsed.schedule = value
    else if (name.startsWith("source")) parsed.source = value
    else if (name === "sha") parsed.sha = value
    else if (name === "action") parsed.action = value
    else if (name === "to") parsed.to = value
    else if (name === "pattern") parsed.pattern = value
    else if (name === "dir") parsed.dir = value
    else if (name === "file") parsed.file = value
    else parsed.id = value
  })
  if (parsed.ids && parsed.collection === undefined) throw usageError("--id requires --collection.")
  if (command.name === "previews" && !parsed.help) {
    if (parsed.action !== "comment") throw usageError(`Unknown previews action: ${parsed.action}. Use \`vitehub content previews comment --pr <number>\`.`)
    if (parsed.pr === undefined) throw usageError("Missing --pr.")
  }
  if (command.options.includes("at") && parsed.at === undefined && !parsed.help) throw usageError("Missing --at.")
  if (command.options.includes("revision") && parsed.revision === undefined && !parsed.help) throw usageError("Missing --revision. `vitehub content revisions` lists them.")
  if (command.options.includes("at") && parsed.at !== undefined && !parsed.help) {
    const value = parsed.at.trim()
    const date = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? new Date(value) : undefined
    if (!date || Number.isNaN(date.getTime())) throw contentErrorDiagnostics.CONTENT_R0011({ message: `[vitehub] schedule({ at }) must be a Date or an ISO timestamp with a time zone, such as "2026-10-20T09:00:00Z"; received ${JSON.stringify(parsed.at)}.` })
    if (date.getTime() <= Date.now()) throw contentErrorDiagnostics.CONTENT_R0011({ message: `[vitehub] schedule({ at }) must be in the future; received ${date.toISOString()}. Use publish({ expect }) to publish now.` })
  }
  if (parsed.ifDigest !== undefined && parsed.file === undefined) throw usageError("--if-digest requires --file. An editor session pins the digest it opened.")
  if (command.name === "check") {
    if (parsed.dir === undefined && (parsed.pageUrl ?? parsed.schema ?? parsed.site ?? parsed.ignore ?? parsed.titleTemplate) !== undefined) {
      throw usageError("--page-url, --schema, --site, --ignore, and --title-template need --dir. A running app reads them from defineContent({ check }).")
    }
    if (parsed.dir !== undefined && parsed.sha !== undefined) throw usageError("--sha checks a commit of a github() Source in the running app, and --dir checks a folder. Pass one.")
    if (parsed.dir !== undefined && parsed.ref !== undefined) throw usageError("--ref checks the collections of the running app, and --dir checks a folder. Pass one.")
    if (parsed.sha !== undefined && parsed.ref !== undefined) throw usageError("--sha checks one commit, and --ref checks the head of a ref. Pass one.")
  }
  return parsed
}

function requestBody(parsed: ParsedContentArgs): ContentDevRequestOptions {
  const body: ContentDevRequestOptions = {}
  if (parsed.collection !== undefined) body.collection = parsed.collection
  if (parsed.id !== undefined) body.id = parsed.id
  if (parsed.ids !== undefined) body.ids = parsed.ids
  if (parsed.ref !== undefined) body.ref = parsed.ref
  if (parsed.limit !== undefined) body.limit = parsed.limit
  if (parsed.cursor !== undefined) body.cursor = parsed.cursor
  if (parsed.search !== undefined) body.search = parsed.search
  if (parsed.status !== undefined) body.status = parsed.status
  if (parsed.site !== undefined) body.site = parsed.site
  return body
}

function writeFailure(parsed: Pick<ParsedContentArgs, "json">, context: ContentCliContext, failure: ContentCliFailure): number {
  if (parsed.json) context.stdout.write(`${JSON.stringify({ error: failure }, null, 2)}\n`)
  else context.stderr.write(`${failure.message}\n${failure.fix ? `Fix: ${failure.fix}\n` : ""}`)
  return 1
}

function isJsonSchema(value: unknown): value is JsonSchema {
  if (!isRecord(value)) return false
  const { type, properties, required, items } = value
  return (type === undefined || typeof type === "string" || (Array.isArray(type) && type.every(entry => typeof entry === "string")))
    && (properties === undefined || (isRecord(properties) && Object.values(properties).every(isJsonSchema)))
    && (required === undefined || (Array.isArray(required) && required.every(entry => typeof entry === "string")))
    && (items === undefined || isJsonSchema(items))
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

function issueLines(issues: readonly ContentFieldIssue[], indent = "  "): string[] {
  return issues.map((issue) => {
    const where = [issue.field, ...issue.path].filter(segment => segment !== undefined).join(".")
    return `${indent}${where ? `${where}: ` : ""}${issue.message}`
  })
}

/** Unified diff from `published` to `draft`. Empty when both sides are equal. */
export function contentDocumentDiff(result: Pick<ContentDevDiffResult, "draft" | "path" | "published">): string {
  if (result.published?.digest === result.draft?.digest) return ""
  return createTwoFilesPatch(
    result.published ? `published/${result.path}` : "/dev/null",
    result.draft ? `draft/${result.path}` : "/dev/null",
    result.published?.text ?? "",
    result.draft?.text ?? "",
    undefined,
    undefined,
    { context: 3, headerOptions: FILE_HEADERS_ONLY },
  )
}

function writeCollections(result: ContentDevCollectionsResult, context: ContentCliContext): void {
  if (!result.collections.length) {
    context.stderr.write("No document collections. Add defineContent({ workspace, collections }) to server/content.ts.\n")
    return
  }
  const lines: string[] = []
  for (const collection of result.collections) {
    const states = (["published", "changed", "draft", "deleted"] as const)
      .filter(state => collection.states[state])
      .map(state => `${collection.states[state]} ${state}`)
    lines.push(
      `${collection.name}  ${collection.path}${collection.kind === "singleton" ? "  singleton" : ""}`,
      `  Fields: ${collection.fields.length ? collection.fields.join(", ") : "none"}`,
      `  Documents: ${collection.documents}${states.length ? ` (${states.join(", ")})` : ""}`,
    )
  }
  context.stdout.write(`${lines.join("\n")}\n`)
}

function statusNotes(status: Pick<ContentDocumentStatus, "issues" | "schedule" | "translations">): string {
  const notes: string[] = []
  if (status.issues) notes.push(plural(status.issues, "issue"))
  for (const [locale, state] of Object.entries(status.translations ?? {})) {
    if (state !== "current") notes.push(`${locale} ${state}`)
  }
  if (status.schedule) {
    notes.push(status.schedule.status === "failed"
      ? `schedule ${status.schedule.id} failed`
      : `${status.schedule.status === "overdue" ? "overdue since" : "scheduled"} ${status.schedule.at}`)
  }
  return notes.join("; ")
}

function renameKey(document: { collection: string, id: string, locale?: string | undefined }): string {
  return JSON.stringify([document.collection, document.locale ?? null, document.id])
}

function referenceLabel(document: { collection: string, id: string, locale?: string }): string {
  return `${document.collection}/${document.id}${document.locale === undefined ? "" : ` (${document.locale})`}`
}

function renamedOldIds<TDocument extends { collection: string, locale?: string | undefined, renamedFrom?: string | undefined }>(documents: readonly TDocument[]): Set<string> {
  return new Set(documents.flatMap(document => document.renamedFrom === undefined ? [] : [renameKey({ ...document, id: document.renamedFrom })]))
}

function writeStatus(result: ContentDevStatusResult, context: ContentCliContext): void {
  if (!result.documents.length && !result.warnings?.length) {
    context.stderr.write("No documents.\n")
    return
  }
  const moved = renamedOldIds(result.documents)
  const documents = result.documents.filter(document => !moved.has(renameKey(document)))
  const stateOf = (document: ContentDocumentStatus) => document.renamedFrom === undefined ? document.state : "rename"
  const width = Math.max(...documents.map(document => stateOf(document).length))
  if (documents.length) context.stdout.write(`${documents.map((document) => {
    const notes = statusNotes(document)
    const from = document.renamedFrom === undefined ? "" : `${document.collection}/${document.renamedFrom} to `
    return `${stateOf(document).padEnd(width)}  ${from}${document.collection}/${document.id}${notes ? `  (${notes})` : ""}`
  }).join("\n")}\n`)
  for (const warning of result.warnings ?? []) context.stdout.write(`warning  ${referenceLabel(warning)}  ${warning.field}: ${warning.target.collection}/${warning.target.id} does not exist on draft\n`)
}

function writeList(result: ContentDevListResult, context: ContentCliContext): void {
  if (!result.items.length) context.stderr.write(`No documents in ${result.collection} on ${result.ref}.\n`)
  else {
    const state = Math.max(...result.items.map(item => item.state.length))
    const id = Math.max(...result.items.map(item => item.id.length))
    context.stdout.write(`${result.items.map((item) => {
      const title = item.title === item.id ? "" : `  ${item.title}`
      return `${item.state.padEnd(state)}  ${item.id.padEnd(id)}${title}${item.issues ? `  (${plural(item.issues, "issue")})` : ""}`.trimEnd()
    }).join("\n")}\n`)
  }
  if (result.cursor) context.stderr.write(`${result.total} documents. Next page: --cursor ${result.cursor}\n`)
}

function writeRevisions(result: ContentDevRevisionsResult, context: ContentCliContext): void {
  if (!result.revisions.length) context.stderr.write(`No ${result.ref} revisions of ${result.collection}/${result.id}.\n`)
  for (const revision of result.revisions) {
    const content: unknown = revision.metadata?.content
    const action: unknown = isRecord(content) ? content.action : undefined
    context.stdout.write(`${[revision.id, new Date(revision.createdAt).toISOString(), String(action) === action ? action : "", revision.message ?? ""].filter(Boolean).join("  ")}\n`)
  }
  if (result.cursor) context.stderr.write(`More revisions may exist. Next page: --cursor ${result.cursor}\n`)
}

function writeSchedules(result: ContentDevSchedulesResult, context: ContentCliContext): void {
  if (!result.schedules.length) {
    context.stderr.write("No schedules.\n")
    return
  }
  const width = Math.max(...result.schedules.map(schedule => schedule.status.length))
  const lines = result.schedules.flatMap((schedule) => {
    const documents = schedule.expect.map(document => `${document.collection}/${document.id}`).join(", ")
    const line = `${schedule.status.padEnd(width)}  ${schedule.at}  ${schedule.id}  ${documents}`
    return schedule.failure ? [line, `  ${schedule.failure.code}: ${schedule.failure.message.replace(/^\[vitehub\]\s*/, "").split("\n")[0]}`] : [line]
  })
  context.stdout.write(`${lines.join("\n")}\n`)
}

function writeSchema(result: ContentDevSchemaResult, context: ContentCliContext): void {
  const width = Math.max(0, ...result.fields.map(field => field.name.length))
  const typeWidth = Math.max(0, ...result.fields.map(field => field.type.length))
  const lines = result.fields.map((field) => {
    const notes = [field.required ? "required" : "optional", ...(field.references ? [`references ${field.references}`] : []), ...(field.default === undefined ? [] : [`default ${JSON.stringify(field.default)}`]), ...(field.description ? [field.description] : [])]
    return `${field.name.padEnd(width)}  ${field.type.padEnd(typeWidth)}  ${notes.join(", ")}`
  })
  lines.push(
    `\n${result.name}  ${result.kind}  ${result.format}`,
    `  Path: ${result.paths.join(", ")}`,
    ...(result.url ? [`  URL: ${result.url}`] : []),
    ...(result.titleField ? [`  Title field: ${result.titleField}`] : []),
    ...(result.sort ? [`  Sorted by: ${result.sort.field} ${result.sort.direction}`] : []),
    ...(result.locales ? [`  Locales: ${result.locales.join(", ")}`] : []),
  )
  if (result.components) {
    lines.push("\nComark components")
    for (const [tag, component] of Object.entries(result.components)) {
      const marker = component.kind === "inline" ? ":" : "::"
      lines.push([`${marker}${tag}`, component.label, component.description].filter(Boolean).join("  "))
      for (const [name, prop] of Object.entries(component.props ?? {})) {
        lines.push(`  ${name}  ${prop.type}${prop.default === undefined ? "" : `, default ${JSON.stringify(prop.default)}`}`)
      }
    }
  }
  context.stdout.write(`${lines.join("\n")}\n`)
}

function writeSitemap(result: ContentDevSitemapResult, parsed: Pick<ParsedContentArgs, "xml">, context: ContentCliContext): void {
  if (parsed.xml) {
    context.stdout.write(renderContentSitemap(result.entries))
    return
  }
  if (!result.entries.length) {
    context.stderr.write("No sitemap URLs. Add `url` to documents() and publish documents that are not noindex.\n")
    return
  }
  context.stdout.write(`${result.entries.map(entry => entry.lastmod ? `${entry.loc}  ${entry.lastmod}` : entry.loc).join("\n")}\n`)
}

function writeCheck(result: ContentCheckResult, parsed: Pick<ParsedContentArgs, "json">, context: ContentCliContext): number {
  if (parsed.json) {
    context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return result.ok ? 0 : 1
  }
  const several = result.sources.length > 1
  for (const finding of result.findings) {
    const at = `${several && finding.collection === undefined ? `${finding.source}/` : ""}${finding.line === null ? finding.path : `${finding.path}:${finding.line}`}`
    context.stdout.write(`${at}  ${finding.severity}  ${finding.code}  ${finding.message}\n`)
  }
  const sources = [
    ...result.sources.map(({ source, sha, pages }) => `${plural(pages, "page")} in ${source}${sha ? ` at ${sha}` : ""}`),
    ...(result.collections ?? []).map(({ collection, ref, revision, documents }) => `${plural(documents, "document")} in ${collection} ${ref ? `on ${ref}` : `at ${revision}`}`),
  ].join(", ")
  const summary = `${sources || "No Sources"}: ${plural(result.errors, "error")}, ${plural(result.warnings, "warning")}.`
  if (result.findings.length) context.stdout.write("\n")
  ;(result.ok ? context.stdout : context.stderr).write(`${summary}\n`)
  return result.ok ? 0 : 1
}

async function runLocalCheck(parsed: ParsedContentArgs, context: ContentCliContext): Promise<number> {
  const { checkContentDirectory } = await import("./check-local.ts")
  let schema: JsonSchema | undefined
  if (parsed.schema !== undefined) {
    let value: unknown
    try {
      value = JSON.parse(await readFile(resolve(context.cwd, parsed.schema), "utf8"))
    }
    catch (error) {
      return writeFailure(parsed, context, { code: "CONTENT_R0069", message: `Could not read the JSON Schema ${parsed.schema}: ${error instanceof Error ? error.message : String(error)}` })
    }
    if (!isJsonSchema(value)) return writeFailure(parsed, context, { code: "CONTENT_R0069", message: `Could not read the JSON Schema ${parsed.schema}: the file does not hold a JSON Schema object.` })
    schema = value
  }
  try {
    const result = await checkContentDirectory({
      dir: resolve(context.cwd, parsed.dir!),
      ...(parsed.source === undefined ? {} : { source: parsed.source }),
      ...(parsed.pageUrl === undefined ? {} : { url: parsed.pageUrl }),
      ...(schema ? { schema } : {}),
      ...(parsed.site === undefined ? {} : { site: parsed.site }),
      ...(parsed.ignore ? { ignoreLinks: parsed.ignore } : {}),
      ...(parsed.titleTemplate === undefined ? {} : { titleTemplate: parsed.titleTemplate }),
    })
    return writeCheck(result, parsed, context)
  }
  catch (error) {
    return writeFailure(parsed, context, failureOf(error))
  }
}

async function runInfer(parsed: ParsedContentArgs, context: ContentCliContext): Promise<number> {
  const { inferCollection } = await import("./infer.ts")
  try {
    const result = await inferCollection(parsed.pattern!, context.cwd)
    if (parsed.json) {
      context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    context.stdout.write(`${result.block}\n`)
    const conflicts = result.fields.filter(field => field.conflicts)
    context.stderr.write([
      `Read ${plural(result.files, "file")} of ${result.path}.`,
      ...conflicts.map(field => `${field.name} is ${field.type} in most files, but ${Object.entries(field.conflicts!).map(([type, files]) => `${type} in ${files.join(", ")}`).join("; ")}.`),
      ...result.skipped.map(entry => `Skipped ${entry.file}: ${entry.reason}`),
      "",
    ].join("\n"))
    return 0
  }
  catch (error) {
    return writeFailure(parsed, context, failureOf(error))
  }
}

function failureOf(error: unknown): ContentCliFailure {
  const failure: ContentCliFailure = { message: error instanceof Error ? error.message : String(error) }
  if (isRecord(error) && String(error.code) === error.code) failure.code = error.code
  if (isRecord(error) && String(error.fix) === error.fix) failure.fix = error.fix
  return failure
}

function headLines(head: ContentSourceHead): string[] {
  const lines = [head.source]
  if (!head.live) lines.push(`  Not live: each load reads the latest commit${head.ref ? ` of ${head.ref}` : ""} without validation.`)
  else if (!head.sha) lines.push("  Head:      none yet. No commit passed validation.")
  else lines.push(`  Head:      ${head.sha}${head.ref ? ` on ${head.ref}` : ""}${head.movedAt ? `, moved ${head.movedAt}` : ""}`)
  if (head.pinned) lines.push(`  Pinned:    yes. \`vitehub content unpin ${head.source}\` follows the branch again.`)
  if (head.checkedAt) lines.push(`  Checked:   ${head.checkedAt}`)
  if (head.rejected) lines.push(`  Rejected:  ${head.rejected.sha} at ${head.rejected.at}${head.diagnostic?.code === "CONTENT_R0019" ? "" : `: ${head.rejected.reason}`}`)
  if (head.webhook) {
    const { at, error, id, result, sha } = head.webhook
    lines.push(`  Webhook:   ${result}${sha ? ` ${sha}` : ""} at ${at}${id ? ` (delivery ${id})` : ""}${error ? `: ${error}` : ""}`)
  }
  if (head.diagnostic) {
    const message = head.diagnostic.message.replace(/^\[vitehub\]\s*/, "").replaceAll("\n", "\n    ")
    lines.push(`  ${head.diagnostic.code}: ${message}`, `  Fix: ${head.diagnostic.fix}`)
  }
  return lines
}

function writeHeads(result: ContentDevHeadResult, context: ContentCliContext): void {
  if (!result.heads.length) {
    context.stderr.write("No github() Sources. Only a github() Source in defineContent({ sources }) has a head.\n")
    return
  }
  context.stdout.write(`${result.heads.map(head => headLines(head).join("\n")).join("\n\n")}\n`)
}

async function runMove(command: ContentCliCommand, parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const source = parsed.source === undefined ? {} : { source: parsed.source }
  const before = command.name === "pin" ? undefined : await call("head", source)
  if (before?.failure) return writeFailure(parsed, context, before.failure)
  const moved = command.name === "pin"
    ? await call("pin", { sha: parsed.sha, ...source })
    : await call(command.name === "unpin" ? "unpin" : "advance", source)
  if (moved.failure) return writeFailure(parsed, context, moved.failure)
  const head = moved.result
  const held = !head.live || (command.name !== "pin" && !head.pinned && head.diagnostic !== null)
  if (parsed.json) {
    context.stdout.write(`${JSON.stringify(head, null, 2)}\n`)
    return held ? 1 : 0
  }
  const previous = before?.result.heads.find(entry => entry.source === head.source)?.sha ?? null
  if (!head.live) context.stdout.write(`${head.source} has no head, so nothing moved.\n`)
  else if (command.name === "pin") context.stdout.write(`Pinned ${head.source} to ${head.sha}. It stays there until \`vitehub content unpin ${head.source}\`.\n`)
  else if (head.pinned) context.stdout.write(`${head.source} is pinned to ${head.sha}, so it did not move. \`vitehub content unpin ${head.source}\` follows the branch again.\n`)
  else if (head.sha !== previous) context.stdout.write(`Moved ${head.source} ${previous ? `from ${previous} ` : ""}to ${head.sha}.\n`)
  else context.stdout.write(`${head.source} stays on ${head.sha ?? "no commit"}.\n`)
  context.stdout.write(`${headLines(head).join("\n")}\n`)
  return held ? 1 : 0
}

const shortDigestLength = 12

function shortDigest(digest: string | null | undefined): string {
  return digest ? digest.slice(0, shortDigestLength) : "deleted"
}

function changeLines(documents: ContentDevPublishResult["documents"]): string {
  const moved = renamedOldIds(documents)
  const deletions = new Map(documents.filter(document => document.change === "delete").map(document => [renameKey(document), document]))
  return documents.filter(document => !moved.has(renameKey(document))).map((document) => {
    const locale = document.locale === undefined ? "" : ` (${document.locale})`
    const line = document.renamedFrom === undefined
      ? `  ${document.change.padEnd(6)}  ${document.collection}/${document.id}`
      : `  rename  ${document.collection}/${document.renamedFrom} to ${document.collection}/${document.id}`
    if (document.digest === undefined) return line + locale
    const uses = document.renamedFrom === undefined ? document.usedIn : deletions.get(renameKey({ ...document, id: document.renamedFrom }))?.usedIn
    const usedIn = uses?.length ? `  (still used by ${[...new Set(uses.map(referenceLabel))].join(", ")})` : ""
    return `${line}${locale}  ${shortDigest(document.digest)}${document.issues ? `  (${plural(document.issues, "issue")})` : ""}${usedIn}`
  }).join("\n")
}

function changedDocuments(failure: ContentCliFailure): Array<{ actual: string | null, collection: string, expected: string | null, id: string }> {
  const details = isRecord(failure.details) ? failure.details : {}
  if (failure.code !== "WORKSPACE_CONFLICT" || details.ref !== "draft" || !Array.isArray(details.documents)) return []
  return details.documents.filter(isRecord).flatMap((document) => {
    const { actual, collection, expected, id } = document
    if (String(collection) !== collection || String(id) !== id) return []
    const digest = (value: unknown) => String(value) === value ? value : null
    return [{ actual: digest(actual), collection, expected: digest(expected), id }]
  })
}

function invalidDocuments(failure: ContentCliFailure): Array<{ collection: string, id: string, issues: ContentFieldIssue[] }> {
  const details = isRecord(failure.details) ? failure.details : {}
  if (failure.code !== "CONTENT_INVALID" || !Array.isArray(details.documents)) return []
  return details.documents.filter(isRecord).flatMap((document) => {
    const { collection, id, issues } = document
    if (String(collection) !== collection || String(id) !== id) return []
    // SAFETY: Content lists the ContentFieldIssue entries of each invalid document.
    return [{ collection, id, issues: Array.isArray(issues) ? issues as ContentFieldIssue[] : [] }]
  })
}

function writePublishFailure(parsed: Pick<ParsedContentArgs, "json">, context: ContentCliContext, failure: ContentCliFailure, verb: "published" | "scheduled"): number {
  if (parsed.json) return writeFailure(parsed, context, failure)
  const changed = changedDocuments(failure)
  if (changed.length) {
    const lines = changed.map(({ actual, collection, expected, id }) =>
      `  ${collection}/${id}  ${actual === null ? "deleted on the draft" : `draft is now ${shortDigest(actual)}`} (you confirmed ${shortDigest(expected)})`)
    context.stderr.write([
      `Nothing was ${verb}. ${plural(changed.length, "draft")} changed after you confirmed:`,
      ...lines,
      `Review them with \`vitehub content diff <collection> <id>\`, then run the ${verb === "published" ? "publish" : "schedule"} again.`,
      "",
    ].join("\n"))
    return 1
  }
  const invalid = invalidDocuments(failure)
  if (invalid.length) {
    context.stderr.write([
      `Nothing was ${verb}. ${plural(invalid.length, "draft")} ${invalid.length === 1 ? "has" : "have"} invalid fields:`,
      ...invalid.flatMap(({ collection, id, issues }) => [`  ${collection}/${id}`, ...issueLines(issues, "    ")]),
      "Fix them with `vitehub content edit <collection> <id>`, then run the command again.",
      "",
    ].join("\n"))
    return 1
  }
  return writeFailure(parsed, context, failure)
}

async function defaultConfirm(question: string): Promise<boolean | undefined> {
  if (!process.stdin.isTTY) return
  const { createInterface } = await import("node:readline/promises")
  const readline = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(?:es)?$/i.test((await readline.question(question)).trim())
  }
  finally {
    readline.close()
  }
}

function defaultEditor(env: NodeJS.ProcessEnv): ((file: string) => Promise<void>) | undefined {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return
  const command = env.VISUAL || env.EDITOR || "vi"
  return async (file) => {
    const { spawn } = await import("node:child_process")
    const child = spawn(`${command} ${JSON.stringify(file)}`, { shell: true, stdio: "inherit" })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", resolve)
    })
    if (code !== 0) throw contentErrorDiagnostics.CONTENT_EDITOR_FAILED({ command, code })
  }
}

async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  return Buffer.concat(chunks).toString("utf8")
}

type ContentDevOperation = keyof ContentDevResults

type ContentDevRequestOptions = Record<string, unknown>

interface ContentDevResults {
  advance: ContentSourceHead
  check: ContentCheckResult
  collections: ContentDevCollectionsResult
  diff: ContentDevDiffResult
  head: ContentDevHeadResult
  list: ContentDevListResult
  pin: ContentSourceHead
  previews: ContentDevPreviewsResult
  publish: ContentDevPublishResult
  remove: ContentDevRemoveResult
  rename: ContentDevRenameResult
  restore: ContentDevSaveResult
  revisions: ContentDevRevisionsResult
  save: ContentDevSaveResult
  schema: ContentDevSchemaResult
  schedule: ContentSchedule
  schedules: ContentDevSchedulesResult
  share: ContentDevShareResult
  show: ContentDevShowResult
  sitemap: ContentDevSitemapResult
  status: ContentDevStatusResult
  unpin: ContentSourceHead
  unschedule: ContentDevUnscheduleResult
}

export type ContentDevCall = <TOperation extends ContentDevOperation>(
  operation: TOperation,
  options: ContentDevRequestOptions,
) => Promise<{ failure: ContentCliFailure, result?: undefined } | { failure?: undefined, result: ContentDevResults[TOperation] }>

async function confirmWrite(parsed: ParsedContentArgs, context: ContentCliContext, options: ContentCliOptions, action: "Delete" | "Publish" | "Schedule"): Promise<number | undefined> {
  if (parsed.yes) return
  const confirmed = options.confirm ? await options.confirm(`${action}? [y/N] `) : await defaultConfirm(`${action}? [y/N] `)
  const code = action === "Delete" ? "CONTENT_DELETE" : "CONTENT_PUBLISH"
  if (confirmed === undefined) {
    const without = `Pass --yes to ${action.toLowerCase()} without a prompt${action === "Delete" ? "" : ", or --dry-run to only list the changes"}.`
    return writeFailure(parsed, context, { code: `${code}_UNCONFIRMED`, message: `${{ Delete: "Deleting", Publish: "Publishing", Schedule: "Scheduling" }[action]} needs confirmation. ${without}` })
  }
  if (!confirmed) return writeFailure(parsed, context, { code: `${code}_CANCELLED`, message: `${action} cancelled.` })
}

async function runPublish(
  command: ContentCliCommand,
  parsed: ParsedContentArgs,
  context: ContentCliContext,
  call: ContentDevCall,
  options: ContentCliOptions,
): Promise<number> {
  const scheduling = command.name === "schedule"
  const plan = await call("publish", { ...requestBody(parsed), dryRun: true, ...(scheduling ? { sourceOnly: true } : {}) })
  if (plan.failure) return writeFailure(parsed, context, plan.failure)
  const pending = plan.result
  const verb = scheduling ? "schedule" : "publish"
  if (parsed.dryRun || !pending.documents.length) {
    if (parsed.json) context.stdout.write(`${JSON.stringify(parsed.dryRun ? pending : { ...pending, dryRun: false }, null, 2)}\n`)
    else if (!pending.documents.length) context.stderr.write(`Nothing to ${verb}: every selected document is published as drafted.\n`)
    else context.stdout.write(`Would ${verb} ${plural(pending.documents.length, "document")}${scheduling && parsed.at ? ` at ${parsed.at}` : ""}:\n${changeLines(pending.documents)}\n`)
    return 0
  }
  const invalid = pending.documents.some(document => document.issues)
  if (!invalid) {
    if (!parsed.yes && !parsed.json) {
      context.stderr.write(`${scheduling ? "Schedule" : "Publish"} ${plural(pending.documents.length, "document")}${scheduling ? ` at ${parsed.at}` : ""}:\n${changeLines(pending.documents)}\n`)
    }
    const declined = await confirmWrite(parsed, context, options, scheduling ? "Schedule" : "Publish")
    if (declined !== undefined) return declined
  }
  const expect = pending.documents.map(({ collection, id, digest, locale }) => ({ collection, id, digest: digest ?? null, ...(locale === undefined || scheduling ? {} : { locale }) }))
  const message = parsed.message === undefined ? {} : { message: parsed.message }
  if (scheduling) {
    const scheduled = await call("schedule", { at: parsed.at, expect, ...message })
    if (scheduled.failure) return writePublishFailure(parsed, context, scheduled.failure, "scheduled")
    if (parsed.json) context.stdout.write(`${JSON.stringify(scheduled.result, null, 2)}\n`)
    else context.stdout.write(`Scheduled ${plural(scheduled.result.expect.length, "document")} for ${scheduled.result.at} as ${scheduled.result.id}.\nCancel it with \`vitehub content unschedule ${scheduled.result.id}\`.\n`)
    return 0
  }
  const published = await call("publish", { expect, ...message })
  if (published.failure) return writePublishFailure(parsed, context, published.failure, "published")
  const result = published.result
  if (parsed.json) {
    context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  }
  if (!result.revision) {
    context.stderr.write("Nothing to publish: every selected document is published as drafted.\n")
    return 0
  }
  if (result.pullRequest) {
    context.stdout.write(`Opened pull request #${result.pullRequest.number} for ${plural(result.documents.length, "document")}:\n${changeLines(result.documents)}\n${result.pullRequest.url}\nThe documents are published when it merges.\n`)
    if (result.previews?.length) {
      context.stdout.write(`Preview links, signed until ${result.previews[0]!.expiresAt}:\n${result.previews.map(preview => `  ${preview.collection}/${preview.id}${preview.locale === undefined ? "" : ` (${preview.locale})`}  ${preview.url}`).join("\n")}\n`)
    }
    return 0
  }
  context.stdout.write(`Published ${plural(result.documents.length, "document")} in revision ${result.revision.id}:\n${changeLines(result.documents)}\n`)
  return 0
}

function leaseHolder(failure: ContentCliFailure): string | undefined {
  if (failure.code !== "CONTENT_LEASE_HELD" || !isRecord(failure.details) || !isRecord(failure.details.holder)) return
  const holder = failure.details.holder
  const user = isRecord(holder.user) ? holder.user : {}
  const name = String(user.name) === user.name && user.name ? user.name : String(user.id ?? "Someone")
  const since = String(holder.since) === holder.since ? ` since ${holder.since}` : ""
  return `${holder.kind === "live" ? `A live session (${name})` : name} holds the edit lease${since}`
}

function writeSaveFailure(parsed: Pick<ParsedContentArgs, "json">, context: ContentCliContext, failure: ContentCliFailure, document: string, kept?: string, again = "Run the edit again."): number {
  if (parsed.json) return writeFailure(parsed, context, failure)
  const retry = kept ? `Your edit is kept in ${kept}. Save it with \`vitehub content edit ${document.replace("/", " ")} --file ${kept}\`.` : ""
  const holder = leaseHolder(failure)
  if (holder) {
    context.stderr.write(`Nothing was saved. ${holder} on ${document}.\nWait until they finish, or pass --override-lease to write anyway.\n${retry ? `${retry}\n` : ""}`)
    return 1
  }
  if (failure.code === "WORKSPACE_CONFLICT") {
    const details = isRecord(failure.details) ? failure.details : {}
    const actual = String(details.actual) === details.actual ? `draft is now ${shortDigest(details.actual)}` : "the draft was deleted"
    context.stderr.write(`Nothing was saved. ${document} changed after you opened it (${actual}).\n${retry || again}\n`)
    return 1
  }
  context.stderr.write(`${failure.message}\n${retry ? `${retry}\n` : ""}`)
  return 1
}

async function runEdit(parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall, options: ContentCliOptions): Promise<number> {
  const target = { collection: parsed.collection!, ...(parsed.id === undefined ? {} : { id: parsed.id }) }
  const save = { ...target, ...(parsed.message === undefined ? {} : { message: parsed.message }), ...(parsed.overrideLease ? { lease: "override" as const } : {}) }
  let text: string
  let ifDigest: string | null | undefined
  let document = `${target.collection}${target.id === undefined ? "" : `/${target.id}`}`
  let kept: string | undefined
  let cleanup: (() => Promise<void>) | undefined
  if (parsed.file !== undefined) {
    try {
      text = parsed.file === "-" ? await readStandardInput() : await readFile(resolve(context.cwd, parsed.file), "utf8")
    }
    catch (error) {
      return writeFailure(parsed, context, { message: `Could not read ${parsed.file}: ${error instanceof Error ? error.message : String(error)}` })
    }
    ifDigest = parsed.ifDigest
  }
  else {
    const editor = options.editor ?? defaultEditor(context.env)
    if (!editor) return writeFailure(parsed, context, { code: "CONTENT_R0014", message: "`vitehub content edit` needs --file <path> or an interactive terminal for $EDITOR." })
    const shown = await call("show", { ...target, create: true })
    if (shown.failure) return writeFailure(parsed, context, shown.failure)
    document = `${shown.result.collection}/${shown.result.id}`
    const directory = await mkdtemp(join(tmpdir(), "vitehub-content-"))
    const file = join(directory, basename(shown.result.path))
    cleanup = () => rm(directory, { force: true, recursive: true })
    await writeFile(file, shown.result.text, "utf8")
    try {
      await editor(file)
    }
    catch (error) {
      await cleanup()
      return writeFailure(parsed, context, failureOf(error))
    }
    try {
      text = await readFile(file, "utf8")
    }
    catch (error) {
      await cleanup()
      return writeFailure(parsed, context, { message: `Could not read edited file: ${error instanceof Error ? error.message : String(error)}` })
    }
    if (text === shown.result.text) {
      await cleanup()
      context.stderr.write(`No changes: ${document} was not saved.\n`)
      return 0
    }
    ifDigest = shown.result.digest
    kept = file
  }
  const saved = await call("save", { ...save, text, ...(ifDigest === undefined ? {} : { ifDigest }) })
  if (saved.failure) return writeSaveFailure(parsed, context, saved.failure, document, kept)
  await cleanup?.()
  const result = saved.result
  if (parsed.json) {
    context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  }
  context.stdout.write(`Saved ${result.collection}/${result.id} to the draft as ${shortDigest(result.digest)}.\n`)
  if (result.issues?.length) {
    context.stderr.write([
      `The draft has ${plural(result.issues.length, "field issue")}. Publishing refuses it until they are fixed:`,
      ...issueLines(result.issues),
      "",
    ].join("\n"))
  }
  return 0
}

async function runRemove(parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall, options: ContentCliOptions): Promise<number> {
  const target = { collection: parsed.collection!, ...(parsed.id === undefined ? {} : { id: parsed.id }) }
  const shown = await call("show", target)
  if (shown.failure) return writeFailure(parsed, context, shown.failure)
  const document = `${shown.result.collection}/${shown.result.id}`
  if (!parsed.yes && !parsed.json) context.stderr.write(`Delete ${document} from the draft. The next publish deletes it from the site.\n`)
  const declined = await confirmWrite(parsed, context, options, "Delete")
  if (declined !== undefined) return declined
  const removed = await call("remove", {
    ...target,
    ifDigest: shown.result.digest,
    ...(parsed.message === undefined ? {} : { message: parsed.message }),
    ...(parsed.overrideLease ? { lease: "override" } : {}),
  })
  if (removed.failure) return writeSaveFailure(parsed, context, removed.failure, document, undefined, "Run the command again.")
  if (parsed.json) context.stdout.write(`${JSON.stringify(removed.result, null, 2)}\n`)
  else context.stdout.write(`Deleted ${document} from the draft. Publish to delete it from the site.\n`)
  return 0
}

async function runRename(parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const shown = await call("show", { collection: parsed.collection, id: parsed.id })
  if (shown.failure) return writeFailure(parsed, context, shown.failure)
  const from = `${shown.result.collection}/${shown.result.id}`
  const renamed = await call("rename", {
    collection: shown.result.collection,
    id: shown.result.id,
    ifDigest: shown.result.digest,
    to: parsed.to,
    ...(parsed.message === undefined ? {} : { message: parsed.message }),
    ...(parsed.overrideLease ? { lease: "override" } : {}),
  })
  if (renamed.failure) return writeSaveFailure(parsed, context, renamed.failure, from, undefined, "Run the command again.")
  if (parsed.json) context.stdout.write(`${JSON.stringify(renamed.result, null, 2)}\n`)
  else context.stdout.write(`Renamed ${from} to ${renamed.result.collection}/${renamed.result.id} on the draft. The site keeps the old URL until you publish.\n`)
  return 0
}

async function runRestore(parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const target = { collection: parsed.collection!, ...(parsed.id === undefined ? {} : { id: parsed.id }) }
  const shown = await call("show", { ...target, create: true })
  if (shown.failure) return writeFailure(parsed, context, shown.failure)
  const document = `${shown.result.collection}/${shown.result.id}`
  const restored = await call("restore", {
    ...target,
    ifDigest: shown.result.digest,
    revision: parsed.revision,
    ...(parsed.message === undefined ? {} : { message: parsed.message }),
    ...(parsed.overrideLease ? { lease: "override" } : {}),
  })
  if (restored.failure) return writeSaveFailure(parsed, context, restored.failure, document, undefined, "Run the command again.")
  if (parsed.json) context.stdout.write(`${JSON.stringify(restored.result, null, 2)}\n`)
  else context.stdout.write(`Restored ${document} from revision ${parsed.revision} to the draft as ${shortDigest(restored.result.digest)}. Publish to put it on the site.\n`)
  return 0
}

async function runPreviewComment(parsed: ParsedContentArgs, context: ContentCliContext, call: ContentDevCall): Promise<number> {
  const { failure, result } = await call("previews", {
    pr: parsed.pr,
    ...(parsed.site === undefined ? {} : { site: parsed.site }),
    ...(parsed.maxAge === undefined ? {} : { maxAge: parsed.maxAge }),
  })
  if (failure) return writeFailure(parsed, context, failure)
  const body = contentPreviewComment(result)
  if (!parsed.post) {
    if (parsed.json) context.stdout.write(`${JSON.stringify({ ...result, comment: body }, null, 2)}\n`)
    else context.stdout.write(body)
    return 0
  }
  const token = context.env.VITEHUB_GITHUB_TOKEN
  if (!token) {
    const error = contentErrorDiagnostics.CONTENT_R0077()
    return writeFailure(parsed, context, { code: "CONTENT_R0077", message: error.message, ...(error.fix ? { fix: error.fix } : {}) })
  }
  let posted
  try {
    posted = await postContentPreviewComment(body, { repo: result.repo, pull: result.pull.number, token, fetch: context.fetch ?? globalThis.fetch })
  }
  catch (error) {
    const code: unknown = Reflect.get(Object(error), "code")
    const fix: unknown = Reflect.get(Object(error), "fix")
    return writeFailure(parsed, context, { message: error instanceof Error ? error.message : String(error), ...(String(code) === code ? { code } : {}), ...(String(fix) === fix ? { fix } : {}) })
  }
  if (parsed.json) context.stdout.write(`${JSON.stringify({ ...result, comment: body, posted }, null, 2)}\n`)
  else context.stdout.write(`${posted.action === "updated" ? "Updated" : "Created"} the preview comment with ${plural(result.pages.length, "page")}: ${posted.url}\n`)
  return 0
}

function projectRoots(rootDir: string): string[] {
  try {
    return [...new Set([rootDir, resolveViteHubProjectRoot(rootDir)])]
  }
  catch {
    return [rootDir]
  }
}

async function runContentCommand(command: ContentCliCommand, args: string[], context: ContentCliContext, options: ContentCliOptions): Promise<number> {
  let parsed: ParsedContentArgs
  try {
    parsed = parseArgs(command, args)
  }
  catch (error) {
    if (hasCliJsonFlag(args)) {
      const failure: ContentCliFailure = { message: error instanceof Error ? error.message : String(error) }
      if (isRecord(error) && String(error.code) === error.code) failure.code = error.code
      if (isRecord(error) && error.details !== undefined) failure.details = error.details
      return writeFailure({ json: true }, context, failure)
    }
    context.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    writeUsage(command, context.stderr)
    return 1
  }
  if (parsed.help) {
    writeUsage(command, context.stdout)
    return 0
  }
  if (command.name === "check" && parsed.dir !== undefined) return await runLocalCheck(parsed, context)
  if (command.name === "infer") return await runInfer(parsed, context)
  if (!parsed.url && !findViteHubDevServerUrl(projectRoots(context.rootDir), context.env)) {
    const error = contentErrorDiagnostics.CONTENT_R0015({ message: `No dev server is running for ${context.rootDir}.` })
    return writeFailure(parsed, context, { code: error.code, fix: error.fix, message: error.message })
  }
  const moving = command.name === "export" || command.name === "load"
  const resolveRoute = moving && context.consoleRoute
  let route: Promise<ViteHubCliConsoleRoute | undefined> | undefined
  const target = {
    env: context.env,
    fetch: context.fetch ?? options.fetch ?? globalThis.fetch,
    rootDir: context.rootDir,
    ...(moving ? { confirmed: parsed.yes } : {}),
    ...(resolveRoute ? { consoleRoute: (url: string, signal: AbortSignal) => route ??= resolveRoute(url, signal) } : {}),
    ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
    ...(parsed.url ? { url: parsed.url } : {}),
  }
  const call: ContentDevCall = async <TOperation extends ContentDevOperation>(operation: TOperation, input: ContentDevRequestOptions) => {
    const result = await callOperationFromCli(target, `content.${operation}`, input)
    if (!result.ok) return { failure: contentCliFailure(result.failure) }
    // SAFETY: The Content operation of the same name returns its documented result type.
    return { result: result.output as ContentDevResults[TOperation] }
  }
  const print = (result: unknown) => context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  switch (command.name) {
    case "export":
    case "load": {
      const { transfer } = await import("./transfer.ts")
      try {
        const result = await transfer(command.name, resolve(context.cwd, parsed.file!), parsed.media ?? [], parsed.yes, target, call)
        if (parsed.json) print(result)
        else context.stdout.write(`${result.action} ${plural(result.documents, "document")} and ${plural(result.files, "file")}.${result.action === "Checked" ? " Pass --yes to load." : result.pullRequest ? ` ${result.pullRequest.url}` : ""}\n`)
        return 0
      }
      catch (error) {
        return writeFailure(parsed, context, failureOf(error))
      }
    }
    case "import": {
      const { runImport } = await import("./import.ts")
      return await runImport({ collection: parsed.collection!, dir: parsed.dir!, dryRun: parsed.dryRun, json: parsed.json, overrideLease: parsed.overrideLease, publish: parsed.publish, ...parsed.message === undefined ? {} : { message: parsed.message } }, context, call)
    }
    case "publish":
    case "schedule":
      return await runPublish(command, parsed, context, call, options)
    case "edit":
      return await runEdit(parsed, context, call, options)
    case "delete":
      return await runRemove(parsed, context, call, options)
    case "rename":
      return await runRename(parsed, context, call)
    case "restore":
      return await runRestore(parsed, context, call)
    case "advance":
    case "pin":
    case "unpin":
      return await runMove(command, parsed, context, call)
    case "previews":
      return await runPreviewComment(parsed, context, call)
    case "check": {
      const { failure, result } = await call("check", { ...(parsed.source === undefined ? {} : { source: parsed.source }), ...(parsed.sha === undefined ? {} : { sha: parsed.sha }), ...(parsed.ref === undefined ? {} : { ref: parsed.ref }) })
      if (failure) return writeFailure(parsed, context, failure)
      return writeCheck(result, parsed, context)
    }
    case "head": {
      const { failure, result } = await call("head", parsed.source === undefined ? {} : { source: parsed.source })
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeHeads(result, context)
      return 0
    }
    case "diff": {
      const { failure, result } = await call("diff", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      const patch = contentDocumentDiff(result)
      if (parsed.json) print({ ...result, diff: patch })
      else if (!patch) context.stderr.write(`No changes: ${result.collection}/${result.id} is published as drafted.\n`)
      else context.stdout.write(patch)
      return 0
    }
    case "share": {
      const { failure, result } = await call("share", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else context.stdout.write(`${result.url}\n`)
      return 0
    }
    case "get": {
      const { failure, result } = await call("show", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else {
        context.stdout.write(result.text)
        if (result.issues?.length) {
          context.stderr.write([`${result.collection}/${result.id} has ${plural(result.issues.length, "field issue")} on ${result.ref}:`, ...issueLines(result.issues), ""].join("\n"))
        }
      }
      return 0
    }
    case "unschedule": {
      const { failure, result } = await call("unschedule", { schedule: parsed.schedule })
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else context.stdout.write(`Removed schedule ${result.schedule}. Nothing it named was published.\n`)
      return 0
    }
    case "sitemap": {
      const { failure, result } = await call("sitemap", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeSitemap(result, parsed, context)
      return 0
    }
    case "schema": {
      const { failure, result } = await call("schema", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeSchema(result, context)
      return 0
    }
    case "collections": {
      const { failure, result } = await call("collections", {})
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeCollections(result, context)
      return 0
    }
    case "list": {
      const { failure, result } = await call("list", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeList(result, context)
      return 0
    }
    case "status": {
      const { failure, result } = await call("status", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeStatus(result, context)
      return 0
    }
    case "revisions": {
      const { failure, result } = await call("revisions", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeRevisions(result, context)
      return 0
    }
    case "scheduled": {
      const { failure, result } = await call("schedules", requestBody(parsed))
      if (failure) return writeFailure(parsed, context, failure)
      if (parsed.json) print(result)
      else writeSchedules(result, context)
      return 0
    }
  }
}

/**
 * Runs one `vitehub content` command against the running dev server or a deployed app.
 * `args[0]` is the command name, for example `status` or `publish`.
 */
export async function runContentCli(args: string[], context: ContentCliContext, options: ContentCliOptions = {}): Promise<number> {
  const [name, ...rest] = args
  const command = contentCommands.find(entry => entry.name === name)
  if (!command) {
    context.stderr.write(`${name ? `Unknown content command: ${name}\n` : ""}Commands: ${contentCommands.map(entry => entry.name).join(", ")}\n`)
    return 1
  }
  return await runContentCommand(command, rest, context, options)
}

export function createContentCliContributor(options: ContentCliOptions = {}): ViteHubCliContributor {
  return {
    namespaces: [{
      description: "Inspect, edit, delete, restore, publish, schedule, and share Content documents, check them, show or move the head of github() Sources, and comment preview links on pull requests, in the running dev server or a deployed app.",
      features: contentCommands.map(command => ({
        description: command.description,
        name: command.name,
        run: async (args: string[], context: ViteHubCliContext) => await runContentCommand(command, args, context, options),
        usage: commandUsage(command),
      })),
      name: "content",
    }],
  }
}
