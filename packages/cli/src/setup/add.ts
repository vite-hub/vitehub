import { existsSync, readFileSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import process from "node:process"
import { createInterface } from "node:readline/promises"

import { i18nLocaleListProblem, mcpPublicRouteNeedsSignedAuth } from "@vite-hub/internal/feature-inputs"
import { featureIds, features, featureSupport, impliedFeatures, installSpecifier } from "@vite-hub/internal/features"
import { createTwoFilesPatch } from "diff"
import { dirname, join, relative } from "pathe"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { interactiveTerminal } from "../interactive.ts"
import { setupExitCodes, setupFailure, writeSetupError, writeSetupJson } from "./envelope.ts"
import { declinedBuilds, installPackages, planPnpmBuilds, writePnpmBuilds } from "./install.ts"
import { editSetupConfig, readSetupProject, setupDefinitionRoot } from "./project.ts"
import { installCommand, missingProviderOption, rateLimitUsesVercelKV, setupContentRequirements, setupContentStore, setupDefinitionLocation, setupFeaturePackages, setupImpliedFeatures, setupStatus, shellQuote, usesViteDefinitionServerDir } from "./status.ts"
import { syncDatabaseIsPostgres, syncDefaultDatabase } from "./sync-database.ts"
import { webhookDatabaseProblem } from "./webhook-database.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ConfigEdit, JsonValue } from "@vite-hub/internal/config-edit"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId, HostSupport } from "@vite-hub/internal/features"
import type { SetupMissing } from "./envelope.ts"
import type { PnpmBuildsChange } from "./install.ts"
import type { SetupConfigPatch, SetupProject } from "./project.ts"
import type { SetupStatus } from "./status.ts"
import { isRecord } from "@vite-hub/internal/object"

export { shellQuote } from "./status.ts"

export interface SetupAddArgs {
  features: FeatureId[]
  json: boolean
  dryRun: boolean
  yes: boolean
  install: boolean
  name?: string
  /** `--option` values, by feature. */
  options: Partial<Record<FeatureId, Record<string, JsonValue>>>
  help: boolean
}

export interface SetupChange {
  /** Relative to the project root. */
  path: string
  /** `delete` is a file that `vitehub remove` deletes; its `after` is empty. */
  kind: "create" | "patch" | "delete"
  before?: string
  after: string
  /** A unified diff from `before` to `after`. */
  diff: string
}

export interface SetupAddPlan {
  /** `planned` for a dry run or a plan that waits for `--yes`, `applied` when done, `unchanged` when there is nothing to do. */
  status: "planned" | "applied" | "unchanged"
  root: string
  host: SetupStatus["host"]
  features: readonly FeatureId[]
  changes: readonly SetupChange[]
  install: { packages: readonly string[], devPackages: readonly string[], command?: string }
  /** Features that the added features turn on. */
  implied: readonly FeatureId[]
  nextSteps: readonly string[]
}

const usage = "vitehub add <feature...> [--name <definition>] [--option <key=value>]... [--dry-run] [--yes] [--no-install] [--json]"

const optionChoices: Partial<Record<string, { values: readonly [string, ...string[]], requires?: FeatureId }>> = {
  "analytics.driver": { values: ["database", "kv", "cloudflare", "plausible", "posthog", "umami"] },
  "cache.driver": { requires: "kv", values: ["kv"] },
  "email.driver": { values: ["resend", "posthog", "log"] },
  "kv.driver": { values: ["upstash"] },
  "realtime.driver": { values: ["memory"] },
  "sandbox.tasks.driver": { values: ["vercel"] },
  "workflow.driver": { values: ["openworkflow"] },
}

const optionExamples: Partial<Record<string, readonly [string, ...string[]]>> = {
  "blob.driver": ["blob.driver=s3", "blob.bucket=<bucket>"],
  "database.connection": ["database.connection.url=libsql://<host>"],
  "workspace.store": ["workspace.store.driver=github", "workspace.store.repo=<owner>/<repo>"],
}

const providerKeys = ["driver", "store"]

function selectsProvider(id: FeatureId, value: JsonValue | undefined, host?: ViteHubHost): boolean {
  if (!isRecord(value)) return false
  if (id === "sandbox") return isRecord(value.tasks) && value.tasks.driver !== undefined
  if (id === "workflow" && host !== "netlify") {
    const configured = (storage: JsonValue | undefined, key: string) => isRecord(storage) && (typeof storage[key] === "string" ? !!storage[key].trim() : isRecord(storage[key]))
    if (configured(value.postgres, "url") || configured(value.sqlite, "path")) return true
  }
  return providerKeys.some(key => value[key] !== undefined)
}

function hostSupport(id: FeatureId, host: ViteHubHost, env: NodeJS.ProcessEnv): HostSupport {
  const support = featureSupport(id, host)
  if (support.level !== "native") return support
  return support.envOverrides?.find(override => env[override.env]?.trim())?.support ?? support
}

const enabledValues: Partial<Record<FeatureId, JsonValue>> = { env: {}, sandbox: { tasks: true } }

function installSpecifiers(packages: readonly string[]): string[] {
  const manifest: JsonValue = JSON.parse(readFileSync(new URL(import.meta.resolve("@vite-hub/cli/package.json")), "utf8"))
  const dependencies = isRecord(manifest) && isRecord(manifest.dependencies) ? manifest.dependencies : {}
  const preview = Object.entries(dependencies).flatMap(([name, specifier]) => {
    if (!name.startsWith("@vite-hub/") || typeof specifier !== "string" || !specifier.startsWith("https://pkg.pr.new/")) return []
    const [base, ref] = specifier.split(`/${name}@`)
    return base && ref ? [{ base, ref }] : []
  })[0]
  return packages.map(name => preview && name.startsWith("@vite-hub/") ? `${preview.base}/${name}@${preview.ref}` : installSpecifier(name))
}

function invalid(message: string, commandUsage = usage): Error {
  return cliErrorDiagnostics.CLI_R0003({ message: `[vitehub] ${message} Usage: ${commandUsage}` })
}

/** The feature id of a command argument, such as `rate-limit` for `rateLimit`. Throws `CLI_R0003` for an unknown feature. */
export function readFeatureId(value: string, commandUsage = usage): FeatureId {
  const key = value.replaceAll("-", "").toLowerCase()
  const id = value.startsWith("-") ? undefined : featureIds.find(item => item.toLowerCase() === key)
  if (!id) throw invalid(`Unknown feature ${JSON.stringify(value)}. Run \`vitehub catalog\` to list the features.`, commandUsage)
  return id
}

function optionValue(value: string, key: string): JsonValue {
  if (key === "i18n.locales" && value.trimStart().startsWith("[")) {
    try {
      return JSON.parse(value)
    }
    catch {
      throw invalid(`--option ${key} must contain a valid JSON array.`)
    }
  }
  if (value === "true" || value === "false" || value === "null" || /^-?\d+(?:\.\d+)?$/u.test(value)) return JSON.parse(value) as JsonValue
  return value
}

function setPath(target: Record<string, JsonValue>, path: readonly string[], value: JsonValue): void {
  const [key, ...rest] = path as [string, ...string[]]
  if (!rest.length) {
    target[key] = value
    return
  }
  const child = target[key]
  const next: Record<string, JsonValue> = isRecord(child) ? { ...child } : {}
  setPath(next, rest, value)
  target[key] = next
}

/** Reads the arguments. Throws `CLI_R0003` for an unknown flag, feature, or option. */
export function readAddArgs(args: readonly string[]): SetupAddArgs {
  const parsed: SetupAddArgs = { dryRun: false, features: [], help: false, install: true, json: false, options: {}, yes: false }
  const rawOptions: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined]
    const value = (): string => {
      const next = inline ?? args[++index]
      if (next === undefined || (inline === undefined && next.startsWith("--"))) throw invalid(`${flag} needs a value.`)
      return next
    }
    if (arg === "--json") parsed.json = true
    else if (arg === "--dry-run") parsed.dryRun = true
    else if (arg === "--yes" || arg === "-y") parsed.yes = true
    else if (arg === "--no-install") parsed.install = false
    else if (arg === "-h" || arg === "--help") parsed.help = true
    else if (flag === "--name") parsed.name = value()
    else if (flag === "--option") rawOptions.push(value())
    else if (arg.startsWith("-")) throw invalid(`Unknown argument ${JSON.stringify(arg)}.`)
    else {
      const id = readFeatureId(arg)
      if (!parsed.features.includes(id)) parsed.features.push(id)
    }
  }
  if (parsed.name !== undefined && !/^[a-z0-9][a-z0-9-]*$/u.test(parsed.name)) {
    throw invalid(`--name ${JSON.stringify(parsed.name)} must use lowercase letters, digits, and dashes, such as \`welcome-email\`.`)
  }
  for (const option of rawOptions) {
    const separator = option.indexOf("=")
    if (separator <= 0) throw invalid(`--option ${JSON.stringify(option)} must be key=value, such as \`email.driver=resend\`.`)
    const path = option.slice(0, separator).split(".")
    const head = featureIds.find(id => id === path[0])
    const id = head ?? (parsed.features.length === 1 ? parsed.features[0] : undefined)
    const keys = head ? path.slice(1) : path
    if (!id || !keys.length || keys.some(key => !key)) throw invalid(`--option ${JSON.stringify(option)} must start with one of the features, such as \`${parsed.features[0] ?? "email"}.driver=resend\`.`)
    if (features[id].configKey === false) throw invalid(`${id} has no options, because it has no key in vitehub().`)
    setPath(parsed.options[id] ??= {}, keys, optionValue(option.slice(separator + 1), `${id}.${keys.join(".")}`))
  }
  return parsed
}


/** `value` as `--option` values under `prefix`, such as `["email.driver=resend"]`. */
export function flattenOptions(prefix: string, value: JsonValue, out: string[] = []): string[] {
  if (isRecord(value)) for (const [key, child] of Object.entries(value)) flattenOptions(`${prefix}.${key}`, child, out)
  else out.push(`${prefix}=${value === null || typeof value !== "object" ? String(value) : JSON.stringify(value)}`)
  return out
}

/** `--option` values by feature. */
export type SetupOptions = Partial<Record<FeatureId, Record<string, JsonValue>>>

/** Builds the command that `rerun` reports: the request with `extra` options and `extraFeatures` added. */
export type SetupRerun = (args: SetupAddArgs, extra?: SetupOptions, extraFeatures?: readonly FeatureId[]) => string

function rerunCommand(args: SetupAddArgs, extra: SetupOptions = {}, extraFeatures: readonly FeatureId[] = []): string {
  const ids = [...args.features, ...extraFeatures.filter(id => !args.features.includes(id))]
  const optionIds = [...new Set([...ids, ...Object.keys(args.options), ...Object.keys(extra)])] as FeatureId[]
  const options = optionIds.flatMap((id) => {
    const merged = mergeValue(args.options[id], extra[id])
    return isRecord(merged) ? flattenOptions(id, merged) : []
  })
  return [
    "vitehub add",
    ...ids,
    ...(args.name ? ["--name", args.name] : []),
    ...options.flatMap(option => ["--option", shellQuote(option)]),
    ...(args.install ? [] : ["--no-install"]),
    ...(args.dryRun ? ["--dry-run"] : ["--yes"]),
    ...(args.json ? ["--json"] : []),
  ].join(" ")
}

/** Merges `patch` into `base`, object key by object key. */
export function mergeValue(base: JsonValue | undefined, patch: JsonValue | undefined): JsonValue | undefined {
  if (patch === undefined) return base
  if (!isRecord(base) || !isRecord(patch)) return patch
  const merged: Record<string, JsonValue> = { ...base }
  for (const [key, value] of Object.entries(patch)) merged[key] = mergeValue(base[key], value)!
  return merged
}

function sameValue(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  if (isRecord(left) && isRecord(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    return [...keys].every(key => sameValue(left[key], right[key]))
  }
  return JSON.stringify(left) === JSON.stringify(right)
}

export function toSource(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(toSource).join(", ")}]`
  if (isRecord(value)) {
    const entries = Object.entries(value).map(([key, child]) => `${/^[A-Z_$][\w$]*$/iu.test(key) ? key : JSON.stringify(key)}: ${toSource(child)}`)
    return entries.length ? `{ ${entries.join(", ")} }` : "{}"
  }
  return JSON.stringify(value)
}

/** A unified diff of `path`. Empty `before` creates a file; empty `after` deletes it. */
export function setupDiff(path: string, before: string, after: string): string {
  return createTwoFilesPatch(before ? `a/${path}` : "/dev/null", after ? `b/${path}` : "/dev/null", before, after, undefined, undefined, { context: 3 })
    .replace(/^=+\n/u, "")
}

function nextValue(id: FeatureId, status: SetupStatus, project: SetupProject, options: Record<string, JsonValue> | undefined): { value: JsonValue } | "expression" | undefined {
  const current = project.config?.ok ? project.config.site.keys[id] : undefined
  if (current?.kind === "expression") return "expression"
  const literal = current?.value
  if (!options) {
    const on = status.features.find(item => item.id === id)!.enabled === "on"
    return on ? undefined : { value: mergeValue(literal, enabledValues[id] ?? true)! }
  }
  const merged = mergeValue(isRecord(literal) ? literal : {}, options)!
  return sameValue(literal, merged) ? undefined : { value: merged }
}

/** A `vitehub add` plan with the file contents that applying it writes. */
export interface SetupAddPlanned {
  plan: SetupAddPlan
  /** The config files that the plan changes: the framework config, `vitehub.config.*`, or both. */
  configFiles: SetupConfigPatch[]
  restartRequired: boolean
  files: { path: string, content: string }[]
  install: { prod: string[], dev: string[] }
  /** The features that are on after the change. */
  enabled: FeatureId[]
  /** The pnpm build policy that the install needs. It is written before the install. */
  workspace?: PnpmBuildsChange
}

/** Plans `vitehub add` without writing anything. Throws `SetupFailure` when the change needs input or is not possible. */
export async function planSetupAdd(project: SetupProject, args: SetupAddArgs, env: NodeJS.ProcessEnv, rerun: SetupRerun = rerunCommand): Promise<SetupAddPlanned> {
  const status = setupStatus(project, env)
  const host = status.host.name
  if (host === "unknown") {
    const file = project.configFile ?? "vite.config.ts"
    const reason = project.config && !project.config.ok ? project.config.reason : "dynamic-options"
    const snippet = args.features.filter(id => features[id].configKey !== false).map(id => `${id}: ${toSource(mergeValue(true, args.options[id])!)},`).join("\n")
    throw setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file, reason, snippet }), setupExitCodes.conflict, { data: { snippet } })
  }

  for (const id of args.features) {
    const support = featureSupport(id, host)
    const current = project.config?.ok ? project.config.site.keys[id] : undefined
    const driver = args.options[id]?.driver ?? (current?.kind === "literal" && isRecord(current.value) ? current.value.driver : undefined)
    if (id === "email" && driver === "cloudflare" && host !== "cloudflare") {
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "The cloudflare driver requires Cloudflare. Choose email.driver=resend, or email.driver=log to print each message and send nothing.", feature: id, host }), setupExitCodes.conflict)
    }
    if (id === "email" && driver === "smtp" && host === "cloudflare") {
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "The \"smtp\" driver opens TCP connections with nodemailer, and Cloudflare Workers cannot run it. On Cloudflare, use the \"cloudflare\" or \"resend\" driver, or a driver module that sends over HTTP.", feature: id, host }), setupExitCodes.conflict)
    }
    if (support.level === "unsupported") {
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: support.detail, feature: id, host }), setupExitCodes.conflict)
    }
  }

  const missing: SetupMissing[] = []
  const inputFixes: string[] = []
  const defaults: Partial<Record<FeatureId, Record<string, JsonValue>>> = {}
  const requires: FeatureId[] = []
  const webhookRequirements = args.features.includes("webhooks") ? ["database", "queue"] as const : []
  const site = project.config?.ok ? project.config.site : undefined
  let rerunnable = true
  const keep = status.features.filter(item => item.enabled === "off" && item.reason === "config" && !args.features.includes(item.id)).map(item => item.id)
  const valueFor = (id: FeatureId): JsonValue | undefined => {
    const current = project.config?.ok ? project.config.site.keys[id] : undefined
    return mergeValue(current?.kind === "literal" ? current.value : undefined, args.options[id])
  }
  const addsEditableContent = args.features.includes("content") || args.features.includes("cms")
  const editableFeature: FeatureId = args.features.includes("cms") && !args.features.includes("content") ? "cms" : "content"
  const serverDirs = setupDefinitionLocation(project, "content")?.serverDirs ?? []
  const existingContent = addsEditableContent && project.config?.ok
    ? serverDirs.flatMap(directory => features.content.definition!.conflicts("").map(file => join(directory, relative("server", file)))).find(existsSync)
    : undefined
  const existingStore = setupContentStore(project)
  if (existingContent && !existingStore && args.features.includes("cms")) {
    const file = relative(project.root, existingContent)
    throw setupFailure(cliErrorDiagnostics.SETUP_CMS_STORE_MANUAL({ file }), setupExitCodes.conflict)
  }
  const scaffoldContent = addsEditableContent && project.config?.ok && !existingContent
  const contentStore = scaffoldContent ? "blob-database" : existingStore
  const contentRequirements = addsEditableContent ? setupContentRequirements(contentStore) : []
  if (scaffoldContent) {
    for (const id of contentRequirements) {
      if (keep.includes(id) && !args.options[id]) {
        const detail = `The editable ${features[editableFeature].title} starter requires ${features[id].title}. Remove \`${id}: false\` or add \`${id}\` to the same command.`
        throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail, feature: editableFeature, host }), setupExitCodes.conflict)
      }
    }
    const database = valueFor("database")
    const connection = isRecord(database) && isRecord(database.connection) ? database.connection : undefined
    if (typeof connection?.url === "string" && /^postgres(?:ql)?:/iu.test(connection.url)) {
      const detail = `The editable ${features[editableFeature].title} starter requires SQLite, hosted libSQL, or D1. Select a SQLite-compatible Database instead of Postgres.`
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail, feature: editableFeature, host }), setupExitCodes.conflict)
    }
  }
  const inputFeatures = [...args.features, ...setupImpliedFeatures(args.features, keep.filter(id => id !== "database"), contentStore)]
  if (inputFeatures.includes("database") && keep.includes("database")) requires.push("database")
  for (const id of webhookRequirements) {
    const current = site?.keys[id]
    const selected = args.features.includes(id) || args.options[id]
    const detail = current?.kind === "expression" || (site?.spread && !current)
      ? `Confirm ${features[id].title} is enabled and set it with a static config value before adding Webhooks.`
      : current?.kind === "literal" && current.value === false && !selected
        ? `Webhooks requires ${features[id].title}. Remove \`${id}: false\` or add \`${id}\` to the same command.`
        : id === "database" ? webhookDatabaseProblem(project, valueFor(id), host) : undefined
    if (detail) throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail, feature: "webhooks", host }), setupExitCodes.conflict)
    if (!inputFeatures.includes(id)) inputFeatures.push(id)
    if (!current && !args.features.includes(id) && !requires.includes(id)) requires.push(id)
  }
  const requireFeature = (required: FeatureId) => {
    for (const id of [required, ...impliedFeatures([required], keep.filter(id => id !== "database"))]) {
      if (!inputFeatures.includes(id)) inputFeatures.push(id)
      if ((id === required || keep.includes(id)) && !args.features.includes(id) && !requires.includes(id) && status.features.find(item => item.id === id)?.enabled !== "on") requires.push(id)
    }
  }
  for (const id of inputFeatures) {
    const support = featureSupport(id === "database" && contentRequirements.includes(id) ? editableFeature : id, host)
    const current = project.config?.ok ? project.config.site.keys[id] : undefined
    const value = valueFor(id)
    if (id === "observability" && isRecord(value) && value.papercuts) {
      const agent = valueFor("agent")
      if (host === "netlify" || (isRecord(agent) && agent.runtime === "deno")) {
        throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "observability.papercuts requires Nitro-hosted Agents. Netlify and the Agent Deno runtime are not supported.", feature: id, host }), setupExitCodes.conflict)
      }
      requireFeature("agent")
      requireFeature("console")
    }
    if (id === "observability" && isRecord(value) && value.posthog) requireFeature("env")
    if (id === "realtime" && args.name !== undefined) requireFeature("workspace")
    if (id === "agent" && host === "deno" && isRecord(value) && value.runtime === "deno") {
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "The Deno host cannot deploy the Agent Deno runtime outside its Nitro entrypoint. Use the host's Nitro runtime instead.", feature: id, host }), setupExitCodes.conflict)
    }
    if (id === "realtime" && isRecord(value) && value.driver !== undefined) {
      const choices = host === "cloudflare" ? ["cloudflare", "auto"] : host === "node" ? ["auto", "postgres", "redis", "memory"] : ["memory"]
      if (typeof value.driver !== "string" || !choices.includes(value.driver)) {
        throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: `realtime.driver must be ${choices.join(" or ")} on this host. ${support.detail}`, feature: id, host }), setupExitCodes.conflict)
      }
    }
    if (id === "cache" && isRecord(value) && value.driver !== undefined) {
      const nativeDriver = { cloudflare: "cloudflare", deno: "deno-kv", netlify: undefined, node: "fs-lite", vercel: "vercel" }[host]
      if (value.driver !== "kv" && value.driver !== nativeDriver) {
        throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: `cache.driver must be ${nativeDriver ? `${nativeDriver} or ` : ""}kv on this host. ${support.detail}`, feature: id, host }), setupExitCodes.conflict)
      }
    }
    const invocations = id === "agent" && isRecord(value) ? value.invocations : undefined
    if (host === "netlify" && invocations !== undefined && invocations !== false) {
      throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "agent.invocations requires Nitro-hosted Agents. Set invocations on each Agent Definition instead, or use agent.invocations=false.", feature: id, host }), setupExitCodes.conflict)
    }
    if (invocations === "database" || (isRecord(invocations) && invocations.store === "database")) {
      requireFeature("database")
    }
    const storageSelected = id === "workflow" && host !== "netlify" && selectsProvider(id, value, host)
    const usesCmsWorkspace = id === "workspace" && contentRequirements.includes(id) && !args.features.includes(id) && !args.options.workspace
    if (support.level === "explicit" && id !== "content" && id !== "cms" && !usesCmsWorkspace && !storageSelected) {
      const field = missingProviderOption(project, support.option, value)
      if (field) {
        const choices = optionChoices[support.option]
        missing.push({ field, ...(choices ? { choices: choices.values } : {}) })
        if (choices) setPath(defaults[id] ??= {}, field.split(".").slice(1), choices.values[0])
        else {
          const example = optionExamples[field]
          inputFixes.push(`${example ? `Pass ${example.map(option => `\`--option ${option}\``).join(" ")}, or set \`${field}\` in the config.` : `Set \`${field}\` with --option or in the config.`} ${support.detail}`)
          rerunnable = false
        }
      }
    }
    for (const [field, choice] of Object.entries(optionChoices)) {
      if (!choice?.requires || !field.startsWith(`${id}.`)) continue
      const key = field.slice(id.length + 1)
      const selected = (isRecord(value) ? value[key] : undefined) ?? defaults[id]?.[key]
      if (typeof selected !== "string" || !choice.values.includes(selected)) continue
      requireFeature(choice.requires)
    }
    if (id === "schedule" && host === "node" && current?.kind !== "expression" && !(isRecord(value) && value.providerOutput === false)) {
      if (isRecord(value) && (value.providerOutput === "nitro" || value.providerOutput === "standalone")) {
        missing.push({ choices: ["auto"], field: "schedule.providerOutput" })
        setPath(defaults.schedule ??= {}, ["providerOutput"], "auto")
      }
      if (isRecord(value) && value.runtime !== undefined && (!isRecord(value.runtime) || value.runtime.driver !== "process")) {
        missing.push({ choices: ["process"], field: "schedule.runtime.driver" })
        setPath(defaults.schedule ??= {}, ["runtime", "driver"], "process")
      }
    }
  }
  const enabledAfter = (id: FeatureId) => inputFeatures.includes(id) || status.features.find(item => item.id === id)?.enabled === "on"
  const agent = valueFor("agent")
  const observabilityValue = valueFor("observability")
  const telemetry = isRecord(observabilityValue) && typeof observabilityValue.service === "string"
  if (inputFeatures.some(id => id === "agent" || id === "observability") && enabledAfter("observability") && telemetry && enabledAfter("agent")
    && (host === "netlify" || (isRecord(agent) && agent.runtime === "deno"))) {
    throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail: "Observability requires Nitro-hosted Agents. Netlify and the Agent Deno runtime are not supported.", feature: "observability", host }), setupExitCodes.conflict)
  }
  for (const id of Object.keys(args.options) as FeatureId[]) {
    if (!inputFeatures.includes(id)) throw invalid(`${id} is not requested or required by ${args.features.join(", ")}.`)
  }
  if (inputFeatures.includes("i18n") && site?.keys.i18n?.kind !== "expression") {
    const i18n = valueFor("i18n")
    const locales = isRecord(i18n) ? i18n.locales : undefined
    const problem = i18nLocaleListProblem(locales)
    if (problem) {
      missing.push({ field: "i18n.locales" })
      inputFixes.push(`${problem} Pass a nonempty JSON array, such as \`--option 'i18n.locales=["en","es"]'\`.`)
      rerunnable = false
    }
  }
  const mcpOAuthSetup = "Include `mcpOAuth()` from `vite-hub/auth/mcp` in the `plugins` of `defineAuth()` in the Auth Definition"
  let needsMcpOAuth = false
  if (inputFeatures.includes("mcp") && site?.keys.mcp?.kind !== "expression") {
    const configuredAuth = site?.keys.auth
    const authStatus = status.features.find(item => item.id === "auth")
    const discoveredAuth = authStatus?.enabled === "on" && authStatus.reason === "default"
    const selectedAuth = args.features.includes("auth") && (!configuredAuth || configuredAuth.kind === "expression" || configuredAuth.value === false)
    const authEnabled = !args.options.auth && (selectedAuth || (configuredAuth?.kind === "literal" && configuredAuth.value === true) || discoveredAuth)
    const mcp = valueFor("mcp")
    const mode = isRecord(mcp) && Object.hasOwn(mcp, "auth") ? mcp.auth : undefined
    const publicRoute = isRecord(mcp) && typeof mcp.publicRoute === "string" ? mcp.publicRoute : undefined
    if ((typeof mode === "boolean" || mode === "optional") && mcpPublicRouteNeedsSignedAuth(publicRoute, mode)) {
      missing.push({ field: "mcp.publicRoute" })
      inputFixes.push("Remove `mcp.publicRoute`, or enable Auth, set `mcp.auth=true`, and add `mcpOAuth()` to the Auth Definition.")
      rerunnable = false
    }
    else if (!authEnabled && authStatus?.enabled === "unknown" && (mode === undefined || mode === true || mode === "optional")) {
      const file = project.configFile ?? "vite.config.ts"
      const snippet = `mcp: ${toSource(isRecord(mcp) ? mcp : true)},`
      const fix = `Confirm Auth is enabled in the app. ${mcpOAuthSetup}. Add this key to the vitehub() options by hand:\n${snippet}`
      const reason = "Auth cannot be determined statically"
      throw setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file, fix, reason }), setupExitCodes.conflict, { data: { snippet } })
    }
    else if (mode === true || mode === "optional" || (mode === undefined && authEnabled)) {
      if (authEnabled) needsMcpOAuth = true
      else {
        missing.push({ field: "auth" })
        inputFixes.push(`Select the \`auth\` feature or enable Auth in the app config. ${mcpOAuthSetup}.`)
        rerunnable = false
      }
    }
    else if (mode !== false) {
      missing.push({ choices: ["true", "optional", "false"], field: "mcp.auth" })
      inputFixes.push("Enable Auth for signed requests and use `mcp.auth=true` or `mcp.auth=optional`, or omit `mcp.auth` to require sign-in by default. Pass `--option mcp.auth=false` only when anyone may call every tool.")
      rerunnable = false
    }
  }
  if (inputFeatures.includes("rateLimit") && keep.includes("kv") && !requires.includes("kv") && site?.keys.rateLimit?.kind !== "expression" && rateLimitUsesVercelKV(host, valueFor("rateLimit"))) {
    missing.push({ field: "kv" })
    inputFixes.push("Add `kv` to the command for shared counts, or pass `--option rateLimit.driver=memory` for counts in one function instance.")
    rerunnable = false
  }
  if (missing.length) {
    const fields = missing.map(item => `\`${item.field}\``).join(", ")
    const fix = inputFixes.length ? inputFixes.join(" ") : undefined
    const command = rerunnable ? rerun(args, defaults, requires) : undefined
    throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ fix, message: `[vitehub] Set ${fields} to add ${args.features.join(", ")} on the ${host} host.`, rerun: command }), setupExitCodes.inputNeeded, {
      missing,
      ...(command ? { rerun: command } : {}),
    })
  }

  const definitionRoot = setupDefinitionRoot(project)
  const customViteRoot = project.framework === "vite" && definitionRoot !== project.root
  const edits: ConfigEdit[] = []
  let expression = false
  const addedFeatures = [...args.features, ...requires]
  for (const id of new Set([...addedFeatures, ...inputFeatures.filter(id => args.options[id])])) {
    if (features[id].configKey === false) continue
    const requiredByWebhooks = webhookRequirements.some(required => required === id)
    const namedStarter = args.name !== undefined && args.features.includes(id) && features[id].definition && features[id].enabledByDiscovery
    const needsConfigKey = requiredByWebhooks || (customViteRoot && usesViteDefinitionServerDir(id) && features[id].enabledByDiscovery)
    const next = needsConfigKey && !site?.keys[id] && !args.options[id]
      ? { value: true }
      : nextValue(id, status, project, args.options[id])
    expression ||= next === "expression"
    if (namedStarter && !needsConfigKey && next !== "expression" && next?.value === true && site && !site.spread && !site.keys[id]) continue
    if (next !== undefined) edits.push({ key: id, op: "set", value: next === "expression" ? mergeValue(true, args.options[id])! : next.value })
  }

  const changes: SetupChange[] = []
  const files: SetupAddPlanned["files"] = []
  let addsDiscovery = false
  let configFiles: SetupConfigPatch[] = []
  const serverDir = relative(project.root, project.serverDirs?.[0] ?? join(project.root, "server"))

  const hasName = (id: FeatureId) => features[id].definition !== undefined && features[id].definition.named !== false
  if (args.name !== undefined && !args.features.some(hasName)) {
    throw invalid(`${args.features.join(", ")} has no Definition files that take a name, so --name has no effect. Features with named Definitions: ${featureIds.filter(hasName).join(", ")}.`)
  }
  const usesDefaultStarter = (id: FeatureId) => args.name === undefined && features[id].definition?.defaultName !== undefined && status.features.find(item => item.id === id)?.enabled !== "on"
  const withStarter = args.features.filter(id => features[id].definition && (id !== "cms" || editableFeature === id) && (args.name !== undefined || !hasName(id) || usesDefaultStarter(id)))
  const syncDatabase = withStarter.includes("sync") ? syncDefaultDatabase(project) : undefined
  const database = valueFor("database")
  if (syncDatabase?.status === "ambiguous") {
    const detail = "The Sync starter cannot choose between multiple Databases. Create a SQLite-compatible Database named default, then run this command again."
    throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail, feature: "sync", host }), setupExitCodes.conflict)
  }
  if (syncDatabase?.files?.some(syncDatabaseIsPostgres) || (syncDatabase?.status === "implicit" && isRecord(database) && database.dialect === "postgresql")) {
    const detail = "The Sync starter requires a SQLite, libSQL, or D1 Default Database. Select a SQLite-compatible Database instead of Postgres."
    throw setupFailure(cliErrorDiagnostics.SETUP_FEATURE_UNSUPPORTED({ detail, feature: "sync", host }), setupExitCodes.conflict)
  }
  const configName = project.configFile ?? (project.framework === "nuxt" ? "nuxt.config.ts" : "vite.config.ts")
  if (withStarter.length) {
    if (!project.config?.ok && withStarter.some(id => features[id].configKey === false)) {
      const reason = project.config ? project.config.reason : "no-vitehub"
      throw setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file: configName, fix: "Add `vitehub()` to the Vite plugins, or `vite-hub/nuxt` to the Nuxt modules, then run the command again.", reason }), setupExitCodes.conflict)
    }
    for (const id of withStarter) {
      const location = setupDefinitionLocation(project, id)
      if (!location) throw setupFailure(cliErrorDiagnostics.SETUP_SERVER_DIR_MANUAL({ framework: project.framework }), setupExitCodes.conflict)
      const starter = features[id].definition!
      const fixed = starter.named === false
      const name = args.name ?? starter.defaultName ?? ""
      const path = relative(project.root, join(location.serverDirs[0]!, relative("server", starter.file(name))))
      const content = starter.template(name)
      const file = join(project.root, path)
      if (existsSync(file)) {
        if (fixed || await readFile(file, "utf8") === content) continue
        throw setupFailure(cliErrorDiagnostics.SETUP_FILE_EXISTS({ file: path }), setupExitCodes.conflict)
      }
      const conflicts = starter.conflicts(name).flatMap(other => other.startsWith("server/")
        ? location.serverDirs.map(directory => relative(project.root, join(directory, relative("server", other))))
        : [relative(project.root, join(location.root, other))])
      const conflict = conflicts.find(other => existsSync(join(project.root, other)))
      if (conflict) {
        if (fixed) continue
        throw setupFailure(cliErrorDiagnostics.SETUP_FILE_EXISTS({ definition: features[id].title, file: conflict, starter: path }), setupExitCodes.conflict)
      }
      files.push({ content, path })
      changes.push({ after: content, diff: setupDiff(path, "", content), kind: "create", path })
      const previous = status.features.find(item => item.id === id)
      const keyed = features[id].configKey !== false
      if ((features[id].enabledByDiscovery || id === "cms") && (!keyed || (site && !site.spread && !site.keys[id])) && (previous?.enabled !== "on" || previous.reason === "implied")) addsDiscovery = true
    }
  }

  if (edits.length) {
    const manualReason = !project.config ? "no-vitehub" : !project.config.ok ? project.config.reason : expression ? "dynamic-options" : undefined
    const snippet = edits.map(edit => edit.op === "set" ? `${edit.key}: ${toSource(edit.value)},` : "").join("\n")
    const manual = (file: string, reason: string) => setupFailure(cliErrorDiagnostics.SETUP_CONFIG_MANUAL({ file, reason, snippet }), setupExitCodes.conflict, { data: { snippet } })
    const result = manualReason ? undefined : editSetupConfig(project, edits)
    if (!result?.ok) throw manual(result?.file ?? configName, result?.reason ?? manualReason ?? "no-vitehub")
    configFiles = result.patches
    for (const patch of configFiles) changes.push({ after: patch.after, before: patch.before, diff: setupDiff(patch.path, patch.before, patch.after), kind: "patch", path: patch.path })
  }

  const alreadyOn = new Set(status.features.filter(item => item.enabled === "on").map(item => item.id))
  const keptOff = keep.filter(id => !requires.includes(id) && !args.options[id])
  const implied = setupImpliedFeatures([...new Set([...alreadyOn, ...addedFeatures])], keptOff, contentStore)
  const enabled = new Set([...alreadyOn, ...addedFeatures, ...implied])
  const packageFeatures = [...new Set([...addedFeatures, ...implied, ...inputFeatures, ...(enabled.has("console") ? ["console" as const] : [])])]
  const plannedKV = edits.find(edit => edit.key === "kv")
  const packageValue = (id: FeatureId) => id === "kv" && plannedKV?.op === "set" ? plannedKV.value : valueFor(id)
  const packages = packageFeatures.flatMap(id => setupFeaturePackages(id, packageValue, host, [...enabled]))
  const install: SetupAddPlanned["install"] = {
    dev: [...new Set(packageFeatures.flatMap(id => features[id].devPackages))].filter(name => !project.declared(name, true)),
    prod: [...new Set(packages)].filter(name => !project.declared(name, false)),
  }
  install.prod = installSpecifiers(install.prod)
  install.dev = installSpecifiers(install.dev)
  const command = installCommand(project.packageManager, install.prod, install.dev)
  const workspace = command ? planPnpmBuilds(project, declinedBuilds(project, host, [...enabled])) : undefined
  if (workspace) changes.unshift({ after: workspace.after, diff: setupDiff(workspace.path, workspace.before ?? "", workspace.after), kind: workspace.before === undefined ? "create" : "patch", path: workspace.path, ...(workspace.before === undefined ? {} : { before: workspace.before }) })

  const restartRequired = addsDiscovery && !configFiles.length
  const nextSteps: string[] = restartRequired ? ["Restart the dev server to load the new feature configuration."] : []
  if (needsMcpOAuth) {
    const [appServerDir, ...layers] = project.serverDirs ?? []
    const authFiles = features.auth.enabledByDiscovery ?? []
    const appFiles = appServerDir ? authFiles.map(name => join(appServerDir, name)) : []
    const definition = appServerDir && [
      ...appFiles,
      ...authFiles.map(name => join(definitionRoot, `server.${name}`)),
      ...layers.flatMap(dir => authFiles.map(name => join(dir, name))),
    ].find(existsSync)
    const target = definition ? ` in \`${relative(project.root, definition)}\`` : ""
    if (!definition && appServerDir) nextSteps.push(`Create an Auth Definition at \`${join(serverDir, "auth.ts")}\` if the app has none.`)
    nextSteps.push(`${mcpOAuthSetup}${target}. https://vitehub.dev/docs/mcp/configure#sign-in-with-mcp-oauth`)
  }
  if (command && !args.install) nextSteps.push(`Install the packages: ${command}`)
  for (const id of implied) {
    if (id === "workspace" && contentRequirements.includes(id)) continue
    const support = featureSupport(id, host)
    if (support.level === "unsupported") nextSteps.push(`${id} is turned on by ${args.features.join(", ")} but is not supported on ${host}: ${support.detail} Set \`${id}: false\` to turn it off.`)
    else if (support.level === "explicit") {
      const option = missingProviderOption(project, support.option, valueFor(id))
      if (option) nextSteps.push(`${id} is turned on by ${args.features.join(", ")}. Set \`${option}\` on ${host}, or set \`${id}: false\`. ${support.detail}`)
    }
  }
  for (const id of [...addedFeatures, ...implied]) {
    if (id === "workspace" && contentRequirements.includes(id) && !args.features.includes(id)) continue
    if (selectsProvider(id, valueFor(id))) continue
    const support = hostSupport(id, host, env)
    if (support.level === "native" && support.guarantee === "process-local") nextSteps.push(`${features[id].title} on ${host} uses ${support.display} by default. ${support.detail}`)
  }
  if (args.name !== undefined && args.features.includes("realtime")) nextSteps.push(`${join(serverDir, "realtime", `${args.name}.ts`)} stores documents in the Workspace "${args.name}". Add a Workspace Definition in ${join(serverDir, "workspaces", `${args.name}.ts`)}.`)
  if (withStarter.includes("sync")) {
    const syncFile = join(serverDir, "sync", `${args.name ?? features.sync.definition?.defaultName}.ts`)
    const defaultFile = join(serverDir, "databases/default.ts")
    nextSteps.push(`In the Default Database Definition (create \`${defaultFile}\` if none exists), import the table from \`${syncFile}\` and add it to the \`schema\` object in \`defineDatabase({ schema: { … } })\`.`)
  }
  for (const id of args.features) nextSteps.push(...((id === "content" || id === "cms") && !contentStore ? [] : features[id].nextSteps ?? []), `${features[id].title}: https://vitehub.dev${features[id].docs}`)
  nextSteps.push("Run `vitehub status` to check the result.")

  const plan: SetupAddPlan = {
    changes,
    features: addedFeatures,
    host: status.host,
    implied: [...new Set([...webhookRequirements.filter(id => requires.includes(id)), ...implied])],
    install: { devPackages: install.dev, packages: install.prod, ...(command ? { command } : {}) },
    nextSteps,
    root: project.root,
    status: changes.length || (command && args.install) ? "planned" : "unchanged",
  }
  return { enabled: [...enabled], files, install, plan, restartRequired, configFiles, ...(workspace ? { workspace } : {}) }
}

/**
 * Applies a `vitehub add` plan: writes the pnpm build policy, installs the packages, writes the starter Definitions,
 * and writes the config last.
 */
export async function applySetupAdd(project: SetupProject, planned: SetupAddPlanned, args: Pick<SetupAddArgs, "install">, context: Pick<ViteHubCliContext, "env" | "spawn"> & Partial<Pick<ViteHubCliContext, "stderr">>): Promise<void> {
  const { dev, prod } = planned.install
  if (planned.workspace) await writePnpmBuilds(planned.workspace)
  if (args.install) {
    for (const [packages, isDev] of [[prod, false], [dev, true]] as const) {
      if (packages.length) await installPackages(context, project.packageManager, packages, isDev, { filesWritten: false, root: project.root })
    }
  }
  await assertConfigFilesUnchanged(project.root, planned.configFiles)
  for (const file of planned.files) {
    await mkdir(dirname(join(project.root, file.path)), { recursive: true })
    try {
      await writeFile(join(project.root, file.path), file.content, { flag: "wx" })
    }
    catch {
      throw setupFailure(cliErrorDiagnostics.SETUP_FILE_EXISTS({ file: file.path }), setupExitCodes.conflict)
    }
  }
  await writeConfigFiles(project.root, planned.configFiles)
}

/** Throws `SETUP_STALE_PLAN` when a config file changed after the plan read it. */
export async function assertConfigFilesUnchanged(root: string, patches: readonly SetupConfigPatch[]): Promise<void> {
  for (const patch of patches) {
    if (await readFile(join(root, patch.path), "utf8") !== patch.before) {
      throw setupFailure(cliErrorDiagnostics.SETUP_STALE_PLAN({ file: patch.path }), setupExitCodes.stalePlan)
    }
  }
}

/** Checks every config file, then writes them. */
export async function writeConfigFiles(root: string, patches: readonly SetupConfigPatch[]): Promise<void> {
  await assertConfigFilesUnchanged(root, patches)
  for (const patch of patches) await writeFile(join(root, patch.path), patch.after)
}

function writePlan(plan: SetupAddPlan, context: ViteHubCliContext): void {
  for (const change of plan.changes) context.stdout.write(change.diff.endsWith("\n") ? change.diff : `${change.diff}\n`)
  const lines = [
    ...(plan.install.command ? [`Install: ${plan.install.command}`] : []),
    ...(plan.implied.length ? [`Also turns on: ${plan.implied.join(", ")}`] : []),
  ]
  if (lines.length) context.stdout.write(`${lines.join("\n")}\n`)
}

function writeResult(plan: SetupAddPlan, context: ViteHubCliContext): void {
  if (plan.status === "unchanged") context.stdout.write(`${plan.features.join(", ")} already on. Nothing to change.\n`)
  else context.stdout.write(`Added ${plan.features.join(", ")}.${plan.changes.length ? ` Changed ${plan.changes.map(change => change.path).join(", ")}.` : ""}\n`)
  context.stdout.write(`\nNext steps:\n${plan.nextSteps.map(step => `- ${step}`).join("\n")}\n`)
}

/** Asks on the terminal whether to apply the changes. */
export async function confirmSetupChange(): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(?:es)?$/iu.test((await terminal.question("Apply these changes? [y/N] ")).trim())
  }
  finally {
    terminal.close()
  }
}

async function runAdd(args: string[], context: ViteHubCliContext): Promise<number> {
  let parsed: SetupAddArgs | undefined
  try {
    parsed = readAddArgs(args)
    if (parsed.help) {
      context.stdout.write(`Usage: ${usage}\n\n${addCommand.description}\n`)
      return setupExitCodes.done
    }
    if (!parsed.features.length) {
      throw setupFailure(cliErrorDiagnostics.SETUP_INPUT_NEEDED({ message: "[vitehub] Name at least one feature, such as `vitehub add kv`." }), setupExitCodes.inputNeeded, {
        missing: [{ choices: featureIds, field: "feature" }],
      })
    }
    const project = await readSetupProject(context.rootDir, context.env)
    const planned = await planSetupAdd(project, parsed, context.env)
    const { plan } = planned
    if (plan.status === "unchanged" || parsed.dryRun) {
      if (parsed.json) writeSetupJson(context, plan)
      else if (plan.status === "unchanged") writeResult(plan, context)
      else writePlan(plan, context)
      return setupExitCodes.done
    }
    if (!parsed.yes) {
      const interactive = !parsed.json && interactiveTerminal(context.env)
      if (!interactive) {
        if (!parsed.json) writePlan(plan, context)
        throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] `vitehub add` changes files and was not confirmed. Without a terminal, pass --yes." }), setupExitCodes.inputNeeded, {
          data: plan,
          rerun: rerunCommand(parsed),
        })
      }
      writePlan(plan, context)
      if (!await confirmSetupChange()) throw setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The change was not confirmed. Nothing was written." }), setupExitCodes.error)
    }
    await applySetupAdd(project, planned, parsed, context)
    const applied: SetupAddPlan = { ...plan, status: "applied" }
    if (parsed.json) writeSetupJson(context, applied)
    else writeResult(applied, context)
    return setupExitCodes.done
  }
  catch (error: unknown) {
    const json = parsed?.json ?? args.includes("--json")
    return writeSetupError(context, json, error)
  }
}

export const addCommand: ViteHubCliCommand = {
  description: "Turn on features: edit vitehub() options, install packages, and create starter Definitions. Reads the config without running it.",
  name: "add",
  run: runAdd,
  usage,
}
