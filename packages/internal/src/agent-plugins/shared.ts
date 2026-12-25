/*
 * Shared parts of the Agent Plugins format core: the supported specification versions, the report shape, and the
 * rules that more than one document uses (JSON text, extension data, command tokens).
 *
 * A parser returns `{ value, reports }`. `value` is `undefined` when the failure boundary of the document is the whole
 * document: the plugin for `plugin.json`, the component for `mcp.json` and `hooks.json`. A report with a defined
 * `value` names a part that the parser ignored. This module reads no files and throws no diagnostics: the caller maps
 * reports to its own catalog.
 */
import * as v from "valibot"

import { isPlainRecord } from "../object.ts"
import { jsonRecord } from "../valibot.ts"
import { isLexicallyContained } from "./lexical.ts"

export const agentPluginsVersions = ["1.0.0", "1.1.0"] as const

export type AgentPluginsVersion = (typeof agentPluginsVersions)[number]

/** Read a schema from a table keyed by a closed union, so a key such as "constructor" never reaches `Object.prototype`. */
export function ownSchema<TTable extends object, TKey extends keyof TTable>(table: TTable, key: TKey): TTable[TKey] {
  // SAFETY: callers pass keys of the closed union that `table` is typed with, so the key is always an own entry.
  return (Object.hasOwn(table, key) ? table[key] : undefined) as TTable[TKey]
}

export type PluginDocumentKind = "plugin" | "mcp" | "hooks"

const documentVersions: Record<PluginDocumentKind, readonly AgentPluginsVersion[]> = {
  plugin: agentPluginsVersions,
  mcp: agentPluginsVersions,
  hooks: ["1.1.0"],
}

/** The canonical `$schema` identifier of a document kind in one specification version. */
export function pluginSchemaId(kind: PluginDocumentKind, version: AgentPluginsVersion): string {
  return `https://agent-plugins.org/schemas/${version}/${kind}.schema.json`
}

/** The supported specification version that a `$schema` value declares, or `undefined`. Hooks exist from 1.1.0. */
export function pluginSchemaVersion(kind: PluginDocumentKind, id: unknown): AgentPluginsVersion | undefined {
  return documentVersions[kind].find(version => pluginSchemaId(kind, version) === id)
}

export type PluginReportPath = Array<string | number>

export interface PluginReport {
  /** Dotted code, such as `manifest.unknown-field` or `mcp.server-invalid`. */
  code: string
  message: string
  /** Where the problem is in the document. */
  path: PluginReportPath
}

export interface PluginParseResult<TValue> {
  value: TValue | undefined
  reports: PluginReport[]
}

/** One report for each Valibot issue, with the issue path after `prefix`. */
export function issueReports(code: string, issues: readonly v.BaseIssue<unknown>[], prefix: PluginReportPath = []): PluginReport[] {
  return issues.map(issue => ({
    code,
    message: issue.message,
    path: [...prefix, ...(issue.path ?? []).map(item => typeof item.key === "number" ? item.key : String(item.key))],
  }))
}

export const jsonObjectSchema = v.custom<Record<string, unknown>>(isPlainRecord, "Expected a JSON object.")

/** Extension data: an object of namespaces whose values are objects. The contents of a namespace are not checked. */
export const extensionsSchema = jsonRecord(jsonObjectSchema)

/**
 * The form of a `command` value, or `undefined` when it is not one executable token. A plugin-relative token starts
 * with `./` and can contain spaces. A bare name has no path separator and no whitespace, so a shell command string
 * such as `node server.js` is not a token. A token has no NUL, a bare name is not `.` or `..`, and a plugin-relative
 * path names a file, so it does not end in `/`, `.` or `..`.
 */
export function commandTokenForm(command: string): "bare" | "plugin-relative" | undefined {
  if (command.includes("\0")) return undefined
  if (command.startsWith("./")) return /(?:^|\/)\.{0,2}$/.test(command.slice(2)) ? undefined : "plugin-relative"
  return /^[^\s/\\]+$/.test(command) && command !== "." && command !== ".." ? "bare" : undefined
}

export const commandSchema = v.pipe(
  v.string(),
  v.check(command => commandTokenForm(command) !== undefined, "Expected a bare executable name or a plugin-relative path that starts with \"./\"."),
  v.check(command => commandTokenForm(command) !== "plugin-relative" || isLexicallyContained(command), "Expected a path that stays in the plugin root."),
)

const documentCodes: Record<PluginDocumentKind, string> = { plugin: "manifest", mcp: "mcp", hooks: "hooks" }

/** Parse the text of a plugin document. Text that is not JSON gives no value and one `json-invalid` report. */
export function parsePluginJson(kind: PluginDocumentKind, text: string): PluginParseResult<unknown> {
  try {
    return { value: JSON.parse(text), reports: [] }
  }
  catch (error) {
    return { value: undefined, reports: [{ code: `${documentCodes[kind]}.json-invalid`, message: error instanceof Error ? error.message : String(error), path: [] }] }
  }
}

/**
 * The top-level checks of `mcp.json` and `hooks.json`: a JSON object with a supported `$schema` of the version that
 * `plugin.json` declares, the one `field` object, and no other field.
 */
export function readComponentDocument(kind: "mcp" | "hooks", field: string, input: unknown, manifestVersion: AgentPluginsVersion): { version: AgentPluginsVersion, members: Record<string, unknown> } | { reports: PluginReport[] } {
  const fail = (code: string, message: string, path: PluginReportPath = []) => ({ reports: [{ code: `${kind}.${code}`, message, path }] })
  if (!isPlainRecord(input)) return fail("invalid", "Expected a JSON object.")
  const version = pluginSchemaVersion(kind, input.$schema)
  if (!version) return fail(typeof input.$schema === "string" ? "version-unsupported" : "invalid", `Expected "$schema" to be a supported Agent Plugins ${kind} schema identifier.`, ["$schema"])
  if (version !== manifestVersion) return fail("version-mismatch", `Expected Agent Plugins ${manifestVersion}, the version that plugin.json declares, but received ${version}.`, ["$schema"])
  const unknown = Object.keys(input).filter(key => key !== "$schema" && key !== field)
  if (unknown.length > 0) return fail("invalid", `Unknown top-level field "${unknown[0]}".`, [unknown[0]!])
  const members = input[field]
  if (!isPlainRecord(members)) return fail("invalid", `Expected "${field}" to be an object.`, [field])
  return { version, members }
}

export function optionalSkillFieldProblem(frontmatter: Record<string, unknown>): string | undefined {
  const { compatibility, metadata } = frontmatter
  if (compatibility !== undefined && (typeof compatibility !== "string" || !compatibility.trim() || compatibility.length > 500)) {
    return "`compatibility` must be a non-empty string of at most 500 characters."
  }
  if (metadata !== undefined && (metadata === null || typeof metadata !== "object" || Array.isArray(metadata) || Object.values(metadata).some(value => typeof value !== "string"))) {
    return "`metadata` must map string keys to string values."
  }
  for (const field of ["license", "allowed-tools"]) {
    if (frontmatter[field] !== undefined && typeof frontmatter[field] !== "string") {
      return `\`${field}\` must be a string.`
    }
  }
  return undefined
}
