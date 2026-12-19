/*
 * Parser for the plugin manifest, `plugin.json` (Agent Plugins specification, section 5).
 *
 * An unknown top-level field is reported and ignored. In 1.0.0, an `extensions` value that is not an object is also
 * reported and ignored. Each other violation rejects the plugin: `value` is `undefined`. Metadata fields are checked by
 * JSON type only, as section 5.4 requires.
 */
import * as v from "valibot"

import { isPlainRecord } from "../object.ts"
import { extensionsSchema, issueReports, ownSchema, pluginSchemaVersion } from "./shared.ts"

import type { AgentPluginsVersion, PluginParseResult, PluginReport } from "./shared.ts"

/** Whether a string is a portable plugin name (section 5.5). */
export function isPluginName(name: string): boolean {
  return name.length <= 64 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) && !/--|\.\./.test(name)
}

const text = v.optional(v.string())

const fields = {
  $schema: v.string(),
  name: v.pipe(v.string(), v.check(isPluginName, "Expected 1 to 64 characters of a-z, 0-9, \"-\" and \".\", with an alphanumeric first and last character and no \"--\" or \"..\".")),
  version: text,
  description: text,
  author: v.optional(v.strictObject({ name: text, email: text, url: text })),
  homepage: text,
  repository: text,
  license: text,
  keywords: v.optional(v.array(v.string())),
  extensions: v.optional(extensionsSchema),
}

const manifestSchemas = {
  "1.0.0": v.object(fields),
  "1.1.0": v.object({ ...fields, displayName: text, privacyPolicyUrl: text, termsOfServiceUrl: text }),
}

export type PluginManifest = Omit<v.InferOutput<(typeof manifestSchemas)["1.1.0"]>, "$schema">

export interface ParsedPluginManifest {
  specVersion: AgentPluginsVersion
  manifest: PluginManifest
}

/** Parse the JSON value of `plugin.json`. */
export function parsePluginManifest(input: unknown): PluginParseResult<ParsedPluginManifest> {
  if (!isPlainRecord(input)) return { value: undefined, reports: [{ code: "manifest.invalid", message: "Expected a JSON object.", path: [] }] }
  const specVersion = pluginSchemaVersion("plugin", input.$schema)
  if (!specVersion) {
    const code = typeof input.$schema === "string" ? "manifest.version-unsupported" : "manifest.invalid"
    return { value: undefined, reports: [{ code, message: "Expected \"$schema\" to be a supported Agent Plugins manifest schema identifier.", path: ["$schema"] }] }
  }
  const schema = ownSchema(manifestSchemas, specVersion)
  const reports: PluginReport[] = Object.keys(input)
    .filter(key => !Object.hasOwn(schema.entries, key))
    .map(key => ({ code: "manifest.unknown-field", message: `Unknown top-level field "${key}" is ignored.`, path: [key] }))
  const ignoresExtensions = specVersion === "1.0.0" && "extensions" in input && !isPlainRecord(input.extensions)
  if (ignoresExtensions) reports.push({ code: "manifest.extensions-ignored", message: "Expected \"extensions\" to be an object. The field is ignored.", path: ["extensions"] })
  const result = v.safeParse(schema, ignoresExtensions ? { ...input, extensions: undefined } : input)
  if (!result.success) return { value: undefined, reports: [...reports, ...issueReports("manifest.invalid", result.issues)] }
  const { $schema: _, ...manifest } = result.output
  return { value: { specVersion, manifest }, reports }
}
