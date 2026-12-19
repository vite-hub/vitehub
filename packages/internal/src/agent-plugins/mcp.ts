/*
 * Parser for the MCP configuration, `mcp.json` (Agent Plugins specification, section 7.2).
 *
 * A failure of the top-level requirements disables the component: `value` is `undefined`. An invalid server entry is
 * reported and skipped, and the other servers load. The rules here are the rules of the specification text, which are
 * stricter than the official schema for `command`, `url` and `headers`. The checks of `command` and `cwd` are lexical:
 * a caller that has a filesystem also resolves links with `resolveContainedPath`.
 */
import * as v from "valibot"

import { jsonRecord } from "../valibot.ts"
import { isLexicallyContained, stdioCwdForm } from "./expansion.ts"
import { commandSchema, extensionsSchema, issueReports, ownSchema, readComponentDocument } from "./shared.ts"

import type { AgentPluginsVersion, PluginParseResult } from "./shared.ts"

/**
 * Whether a string is a valid `url` of a remote server: an absolute HTTP or HTTPS URL without user information and
 * without a fragment. HTTP is valid only for the host `localhost` and for a loopback IP literal.
 */
export function isMcpServerUrl(value: string): boolean {
  if (!/^https?:\/\/[^\s/?#@]+(?:[/?][^\s#]*)?$/i.test(value) || !URL.canParse(value)) return false
  const { protocol, hostname } = new URL(value)
  return protocol === "https:" || hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(hostname)
}

function isHeaderName(name: string): boolean {
  return /^[\w!#$%&'*+.^`|~-]+$/.test(name)
}

function isHeaderValue(value: string): boolean {
  return !/[\r\n\0]|^[ \t]|[ \t]$/.test(value)
}

function hasUniqueHeaderNames(headers: Record<string, string>): boolean {
  const names = Object.keys(headers).map(name => name.toLowerCase())
  return new Set(names).size === names.length
}

const stdioFields = {
  type: v.literal("stdio"),
  command: commandSchema,
  args: v.optional(v.array(v.string())),
  env: v.optional(v.pipe(
    jsonRecord(v.string()),
    v.check(env => !Object.hasOwn(env, "PLUGIN_ROOT") && !Object.hasOwn(env, "PLUGIN_DATA"), "Expected no PLUGIN_ROOT and no PLUGIN_DATA variable. The client sets them."),
  )),
  cwd: v.optional(v.pipe(
    v.string(),
    v.check(cwd => stdioCwdForm(cwd) !== undefined, "Expected a path that starts with \"./\", \"${PLUGIN_ROOT}\" or \"${PLUGIN_DATA}\"."),
    v.check(cwd => isLexicallyContained(stdioCwdForm(cwd)?.rest ?? ""), "Expected a path that stays in its base directory."),
  )),
}

function remoteFields<const TType extends string>(type: TType) {
  return {
    type: v.literal(type),
    url: v.pipe(v.string(), v.check(isMcpServerUrl, "Expected an absolute HTTPS URL, or an HTTP URL of a loopback host, without user information and without a fragment.")),
    headers: v.optional(v.pipe(
      jsonRecord(v.pipe(v.string(), v.check(isHeaderValue, "Expected a valid HTTP header value."))),
      v.check(headers => Object.keys(headers).every(isHeaderName), "Expected valid HTTP header names."),
      v.check(hasUniqueHeaderNames, "Expected each header name one time. Header names are not case-sensitive."),
    )),
  }
}

const extensions = { extensions: v.optional(extensionsSchema) }

const serverSchemas = {
  "1.0.0": v.variant("type", [
    v.strictObject(stdioFields),
    v.strictObject(remoteFields("streamable-http")),
    v.strictObject(remoteFields("sse")),
  ]),
  "1.1.0": v.variant("type", [
    v.strictObject({ ...stdioFields, ...extensions }),
    v.strictObject({ ...remoteFields("streamable-http"), ...extensions }),
    v.strictObject({ ...remoteFields("sse"), ...extensions }),
  ]),
}

export type PluginMcpServer = v.InferOutput<(typeof serverSchemas)["1.1.0"]>

export type PluginStdioMcpServer = Extract<PluginMcpServer, { type: "stdio" }>

export type PluginRemoteMcpServer = Exclude<PluginMcpServer, { type: "stdio" }>

export interface ParsedPluginMcp {
  specVersion: AgentPluginsVersion
  /** The valid servers, by name. */
  servers: Record<string, PluginMcpServer>
}

/** Parse the JSON value of `mcp.json` for a plugin whose manifest declares `manifestVersion`. */
export function parsePluginMcp(input: unknown, options: { manifestVersion: AgentPluginsVersion }): PluginParseResult<ParsedPluginMcp> {
  const document = readComponentDocument("mcp", "mcpServers", input, options.manifestVersion)
  if ("reports" in document) return { value: undefined, reports: document.reports }
  const results = Object.entries(document.members).map(([name, entry]) => ({ name, result: v.safeParse(ownSchema(serverSchemas, document.version), entry) }))
  return {
    value: {
      specVersion: document.version,
      servers: Object.fromEntries(results.flatMap(({ name, result }) => result.success ? [[name, result.output]] : [])),
    },
    reports: results.flatMap(({ name, result }) => result.success ? [] : issueReports("mcp.server-invalid", result.issues, ["mcpServers", name])),
  }
}
