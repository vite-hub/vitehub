import { ask } from "@vite-hub/gateways"
import { defineAgent, type AgentDefinition, type AgentInvoker, type AgentInvocationContextValues, type AgentRuntimeConfig, type ConfiguredAgentDefinition } from "@vite-hub/agent"
import { gmailClient } from "@vite-hub/agent/channels"
import type { AgentRuntimeContext } from "@vite-hub/agent"
import type { GmailChannel } from "@vite-hub/agent/channels"
import { gmail } from "@vite-hub/channels/adapters"
import type { GmailChannelOptions, GmailClient, GmailLabelSettings, GmailMessage } from "@vite-hub/channels/adapters"
import { channelMessageContextKey } from "@vite-hub/agent/channels"
import * as v from "valibot"
import { hasRuntimeType, isRuntimeObject } from "@vite-hub/runtime/internal/runtime-type"
import { labellerErrorDiagnostics } from "./labeller-error-diagnostics.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"

export interface LabellerLabel extends GmailLabelSettings {}

export type LabellerPattern = string | readonly string[]

export interface LabellerRule {
  from?: LabellerPattern
  to?: LabellerPattern
  subject?: LabellerPattern
  body?: LabellerPattern
  listId?: LabellerPattern
  hasLabel?: LabellerPattern
  header?: Readonly<Record<string, LabellerPattern>>
  /** Gmail's own SPF, DKIM and DMARC results (`pass`, `fail`, ...). A method Gmail did not report matches as an empty string. */
  authentication?: Readonly<Partial<Record<"dkim" | "dmarc" | "spf", LabellerPattern>>>
  /** `true` matches mail with a calendar part or an `.ics` attachment, `false` mail without one. */
  calendar?: boolean
  not?: LabellerRule
  label?: string
  archive?: boolean
  read?: boolean
  star?: boolean
  trash?: boolean
}

export interface LabellerAction {
  archive?: boolean
  read?: boolean
  star?: boolean
  trash?: boolean
}

/** Moves mail with a declared `label` that is older than `olderThan` days to Trash. Starred mail stays. */
export interface LabellerCleanupRule {
  /** Gmail label name. Nested labels use `Parent/Child`. */
  label: string
  /** Age in whole days. */
  olderThan: number
}

export interface LabellerOptions {
  /** Labels the Agent may set. Jev chooses only among labels with a `description`; a label without one is set only by rules. */
  labels: Readonly<Record<string, LabellerLabel>>
  rules: Readonly<Record<string, LabellerRule>>
  actions: Readonly<Record<string, LabellerAction>>
  cleanup: Readonly<Record<string, LabellerCleanupRule>>
  bodyLimit: number
  dryRun: boolean
  /** Hide Gmail labels that `labels` does not declare from Gmail's label list when `vitehub channels sync` applies. */
  hideUnmanagedLabels: boolean
  /** Syncs that try one failing message before the Gmail Channel skips it. Defaults to the Channel's 5. */
  maxAttempts?: number
  minConfidence: number
  /**
   * Remove the other declared labels when a message gets its label, and every declared label when no label fits.
   * Use it to correct earlier labels with a replay. Defaults to `false`, which only adds a label.
   */
  relabel: boolean
  trashEnabled: boolean
  client?: GmailClient
  /** Name of the Google Connection that the Gmail Channel calls Gmail through, as in `gmail({ connection })`. */
  connection?: string
}

export interface LabellerDecision {
  label: string
  rule?: string
}

type LabellerResult = {
  label: string | { choice?: unknown, confidence?: unknown, probabilities?: Record<string, unknown> }
  rule?: string
}

const maxBodyLimit = 100_000
const maxPatternLength = 256
const maxHeaderValueLength = 1_000
const reservedLabels = new Set(["NONE", "INBOX", "TRASH", "SPAM", "UNREAD", "STARRED", "IMPORTANT", "SENT", "DRAFT", "ALL", "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS"])

function validateLabels(labels: Readonly<Record<string, LabellerLabel>>): void {
  if (!isRuntimeObject(labels) || Array.isArray(labels)) throw labellerErrorDiagnostics.PRESETS_LABELLER_LABELS_INVALID()
  for (const [name, value] of Object.entries(labels)) {
    if (!name.trim() || name.length > 225 || /\p{Cc}/u.test(name) || reservedLabels.has(name.toUpperCase())) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_LABEL_NAME_INVALID({ name })
    }
    if (!isRuntimeObject(value) || Array.isArray(value)) throw labellerErrorDiagnostics.PRESETS_LABELLER_LABEL_SETTINGS_INVALID({ name })
  }
}

function patternList(value: LabellerPattern | undefined): readonly string[] | undefined {
  if (value === undefined) return
  const values = Array.isArray(value) ? value : [value]
  if (!values.length || values.some(item => !hasRuntimeType(item, "string") || item.length === 0 || item.length > maxPatternLength)) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_PATTERN_INVALID({ max: maxPatternLength })
  }
  return values
}

function compilePattern(value: string): RegExp | undefined {
  const regex = /^\/(.*)\/([a-z]*)$/.exec(value)
  if (!regex) return
  if (regex[1]!.length > maxPatternLength || /[^imsu]/.test(regex[2]!)) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_REGEX_FLAGS_INVALID()
  }
  const source = regex[1]!
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!
    if (character === "\\") {
      const escaped = source[++index]
      if (!escaped || !"\\^$.*+?()[]{}|/".includes(escaped)) {
        throw labellerErrorDiagnostics.PRESETS_LABELLER_REGEX_ESCAPE_INVALID()
      }
    }
    else if ("()[]{}*+?".includes(character)) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_REGEX_SYNTAX_UNSUPPORTED()
    }
  }
  try { return new RegExp(source, regex[2]!) }
  catch { throw labellerErrorDiagnostics.PRESETS_LABELLER_REGEX_INVALID() }
}

type CompiledPattern = RegExp | string

interface CompiledLabellerRule {
  authentication?: readonly (readonly ["dkim" | "dmarc" | "spf", readonly CompiledPattern[]])[]
  body?: readonly CompiledPattern[]
  calendar?: boolean
  from?: readonly CompiledPattern[]
  hasLabel?: readonly CompiledPattern[]
  headers?: readonly (readonly [string, readonly CompiledPattern[]])[]
  label: string
  listId?: readonly CompiledPattern[]
  name: string
  not?: CompiledLabellerRule
  subject?: readonly CompiledPattern[]
  to?: readonly CompiledPattern[]
}

interface MessageMatchCache {
  bodyLower?: string
}

function compilePatterns(value: LabellerPattern | undefined): readonly CompiledPattern[] | undefined {
  const patterns = patternList(value)
  if (!patterns) return
  return patterns.map(candidate => compilePattern(candidate) ?? candidate.toLowerCase())
}

function matchesValue(item: string, patterns: readonly CompiledPattern[], cache?: MessageMatchCache): boolean {
  let lower: string | undefined
  for (const pattern of patterns) {
    if (typeof pattern === "string") {
      lower ??= cache ? (cache.bodyLower ??= item.toLowerCase()) : item.toLowerCase()
      if (lower.includes(pattern)) return true
    }
    else if (pattern.test(item)) {
      return true
    }
  }
  return false
}

function matchesCompiledText(value: string | readonly string[], patterns: readonly CompiledPattern[] | undefined): boolean {
  if (!patterns) return true
  if (typeof value === "string") return matchesValue(value, patterns)
  for (const item of value) {
    if (matchesValue(item, patterns)) return true
  }
  return false
}

function matchesCompiled(message: GmailMessage, rule: CompiledLabellerRule, cache: MessageMatchCache): boolean {
  if (rule.from && !matchesCompiledText(message.from, rule.from)) return false
  if (rule.to && !matchesCompiledText(message.to, rule.to)) return false
  if (rule.subject && !matchesCompiledText(message.subject, rule.subject)) return false
  if (rule.listId && !matchesCompiledText(message.headers["list-id"] || "", rule.listId)) return false
  if (rule.hasLabel && !matchesCompiledText(message.labelIds, rule.hasLabel)) return false
  if (rule.headers) {
    for (const [name, patterns] of rule.headers) {
      if (!matchesCompiledText(Object.hasOwn(message.headers, name) ? message.headers[name] || "" : "", patterns)) return false
    }
  }
  if (rule.authentication) {
    for (const [method, patterns] of rule.authentication) {
      if (!matchesCompiledText(message.authentication?.[method] || "", patterns)) return false
    }
  }
  if (rule.calendar !== undefined && (message.calendar === true) !== rule.calendar) return false
  if (rule.body && !matchesValue(message.body || message.snippet, rule.body, cache)) return false
  if (rule.not && matchesCompiled(message, rule.not, cache)) return false
  return true
}

function explicitAction(rule: LabellerRule | undefined): LabellerAction {
  if (!rule) return {}
  const action: LabellerAction = {}
  for (const key of ["archive", "read", "star", "trash"] as const) {
    if (rule[key] !== undefined) action[key] = rule[key]
  }
  return action
}

function selectedLabel(result: LabellerResult | undefined): string | undefined {
  const label = result?.label
  if (hasRuntimeType(label, "string")) return label
  const choice = label?.choice
  return hasRuntimeType(choice, "string") ? choice : undefined
}

function selectedConfidence(result: LabellerResult): number | undefined {
  if (hasRuntimeType(result.label, "string")) return 1
  const confidence = result.label.confidence
  return hasRuntimeType(confidence, "number") && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : undefined
}

function validateAction(name: string, action: LabellerAction): void {
  for (const key of ["archive", "read", "star", "trash"] as const) {
    if (action[key] !== undefined && !hasRuntimeType(action[key], "boolean")) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_ACTION_FLAG_INVALID({ name, key })
    }
  }
}

function compileRule(name: string, rule: LabellerRule, labels: Readonly<Record<string, LabellerLabel>>, depth = 0): CompiledLabellerRule {
  if (depth > 8) throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_NESTING_TOO_DEEP()
  if (!isRuntimeObject(rule)) throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_INVALID({ name })
  validateAction(`rule "${name}"`, rule)
  const from = compilePatterns(rule.from)
  const to = compilePatterns(rule.to)
  const subject = compilePatterns(rule.subject)
  const body = compilePatterns(rule.body)
  const listId = compilePatterns(rule.listId)
  const hasLabel = compilePatterns(rule.hasLabel)
  const headerEntries = Object.entries(rule.header || {})
  let headers: [string, readonly CompiledPattern[]][] | undefined
  if (headerEntries.length) {
    headers = []
    for (const [header, value] of headerEntries) {
      if (!header.trim() || header.length > maxHeaderValueLength) throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_HEADER_INVALID({ name })
      const compiled = compilePatterns(value)
      if (compiled) headers.push([header.toLowerCase(), compiled])
    }
  }
  const authenticationEntries = Object.entries(rule.authentication || {})
  const authentication: ["dkim" | "dmarc" | "spf", readonly CompiledPattern[]][] = []
  for (const [method, value] of authenticationEntries) {
    if (method !== "dkim" && method !== "dmarc" && method !== "spf") throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_HEADER_INVALID({ name })
    const compiled = compilePatterns(value)
    if (compiled) authentication.push([method, compiled])
  }
  if (rule.calendar !== undefined && !hasRuntimeType(rule.calendar, "boolean")) throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_INVALID({ name })
  if (rule.label !== undefined && (!Object.hasOwn(labels, rule.label) || !rule.label.trim())) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_LABEL_UNDECLARED({ name })
  }
  if (rule.label === undefined && (rule.archive === true || rule.read === true || rule.star === true || rule.trash === true)) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_RULE_LABEL_MISSING({ name })
  }
  const not = rule.not ? compileRule(`${name}.not`, rule.not, labels, depth + 1) : undefined
  return {
    ...(authentication.length ? { authentication } : {}),
    ...(body ? { body } : {}),
    ...(rule.calendar !== undefined ? { calendar: rule.calendar } : {}),
    ...(from ? { from } : {}),
    ...(hasLabel ? { hasLabel } : {}),
    ...(headers?.length ? { headers } : {}),
    label: rule.label || "none",
    ...(listId ? { listId } : {}),
    name,
    ...(not ? { not } : {}),
    ...(subject ? { subject } : {}),
    ...(to ? { to } : {}),
  }
}

function validateAndCompileOptions(options: LabellerOptions): readonly CompiledLabellerRule[] {
  for (const key of ["dryRun", "hideUnmanagedLabels", "relabel", "trashEnabled"] as const) {
    if (!hasRuntimeType(options[key], "boolean")) throw labellerErrorDiagnostics.PRESETS_LABELLER_OPTION_NOT_BOOLEAN({ key })
  }
  validateLabels(options.labels)
  const labelCount = Object.keys(options.labels).length
  if (labelCount < 1 || labelCount > 254) throw labellerErrorDiagnostics.PRESETS_LABELLER_LABEL_COUNT_INVALID()
  if (!Number.isSafeInteger(options.bodyLimit) || options.bodyLimit < 1 || options.bodyLimit > maxBodyLimit) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_BODY_LIMIT_INVALID({ max: maxBodyLimit })
  }
  if (!Number.isFinite(options.minConfidence) || options.minConfidence < 0 || options.minConfidence > 1) {
    throw labellerErrorDiagnostics.PRESETS_LABELLER_MIN_CONFIDENCE_INVALID()
  }
  if (!isRuntimeObject(options.rules) || Array.isArray(options.rules)) throw labellerErrorDiagnostics.PRESETS_LABELLER_RULES_INVALID()
  const compiledRules: CompiledLabellerRule[] = []
  for (const [name, rule] of Object.entries(options.rules || {})) compiledRules.push(compileRule(name, rule, options.labels))
  if (!isRuntimeObject(options.actions) || Array.isArray(options.actions)) throw labellerErrorDiagnostics.PRESETS_LABELLER_ACTIONS_INVALID()
  for (const [label, action] of Object.entries(options.actions || {})) {
    if (!Object.hasOwn(options.labels, label)) throw labellerErrorDiagnostics.PRESETS_LABELLER_ACTION_LABEL_UNDECLARED({ label })
    if (!isRuntimeObject(action) || Array.isArray(action)) throw labellerErrorDiagnostics.PRESETS_LABELLER_ACTION_INVALID({ label })
    validateAction(`action "${label}"`, action)
  }
  if (!isRuntimeObject(options.cleanup) || Array.isArray(options.cleanup)) throw labellerErrorDiagnostics.PRESETS_LABELLER_CLEANUP_INVALID()
  for (const [name, rule] of Object.entries(options.cleanup)) {
    if (!isRuntimeObject(rule) || !hasRuntimeType(rule.label, "string") || !Object.hasOwn(options.labels, rule.label)) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_CLEANUP_LABEL_UNDECLARED({ name })
    }
    if (/["\\\p{Cc}]/u.test(rule.label)) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_CLEANUP_LABEL_NAME_INVALID({ name })
    }
    if (!Number.isSafeInteger(rule.olderThan) || rule.olderThan < 1) {
      throw labellerErrorDiagnostics.PRESETS_LABELLER_CLEANUP_OLDER_THAN_INVALID({ name })
    }
  }
  return compiledRules
}

function decision(message: GmailMessage, rules: readonly CompiledLabellerRule[]): LabellerDecision | undefined {
  const cache: MessageMatchCache = {}
  for (const rule of rules) {
    if (matchesCompiled(message, rule, cache)) return { label: rule.label, rule: rule.name }
  }
}

type LabellerDefinition = AgentDefinition<AgentRuntimeConfig, unknown, AgentInvoker, AgentInvocationContextValues, LabellerResult | LabellerDecision> & { readonly channels: { readonly gmail: GmailChannel } }
export type LabellerAgent = ConfiguredAgentDefinition<LabellerOptions, LabellerDefinition>

let materializingTemplate = true

/** Gmail labelling preset: ordered rules first, then a constrained Jev choice. */
export const labeller: LabellerAgent = defineAgent({
  options: {
    // SAFETY: The preset stores empty label and rule registries until consumer configuration validates them.
    labels: {} as Readonly<Record<string, LabellerLabel>>,
    // SAFETY: Rule entries receive their domain shape during consumer validation.
    rules: {} as Readonly<Record<string, LabellerRule>>,
    // SAFETY: Consumer validation checks each label action before it is used.
    actions: {} as Readonly<Record<string, LabellerAction>>,
    // SAFETY: Consumer validation checks each cleanup rule against the declared labels.
    cleanup: {} as Readonly<Record<string, LabellerCleanupRule>>,
    bodyLimit: 10_000,
    dryRun: true,
    hideUnmanagedLabels: false,
    maxAttempts: undefined,
    minConfidence: 0.6,
    relabel: false,
    trashEnabled: false,
    client: undefined,
    connection: undefined,
  },
  configure: (options): LabellerDefinition => {
    if (materializingTemplate) {
      materializingTemplate = false
      return defineAgent({
        channels: { gmail: gmail({ dryRun: true }) },
        driver: { run: (): LabellerResult => { throw labellerErrorDiagnostics.PRESETS_LABELLER_LABEL_COUNT_INVALID() } },
        intercept: (): LabellerDecision | undefined => undefined,
      })
    }
    const compiledRules = validateAndCompileOptions(options)
    const { labels, rules, actions, bodyLimit, hideUnmanagedLabels, maxAttempts, minConfidence, relabel, trashEnabled, client, connection } = options
    const channelOptions: GmailChannelOptions = { labels, bodyLimit, client, hideUnmanagedLabels, ...(maxAttempts === undefined ? {} : { maxAttempts }), ...(connection === undefined ? {} : { connection }) }
    if (options.dryRun) channelOptions.dryRun = true
    const channel = gmail(channelOptions)
    return defineAgent({
      description: "Label Gmail messages with ordered rules, then a constrained Jev choice.",
      channels: { gmail: channel },
      intercept: ({ context }) => {
        // SAFETY: The Gmail Channel places its validated GmailMessage at this owned context key.
        const message = context.get(channelMessageContextKey) as GmailMessage | undefined
        const selected = message ? decision(message, compiledRules) : undefined
        return selected ? selected : undefined
      },
      driver: {
        ask: {
          label: ask.choice(
            "Choose the Gmail label that best fits this email. Choose none when no declared label clearly fits.",
            { ...Object.fromEntries(Object.entries(labels).flatMap(([name, value]) => value.description ? [[name, value.description]] : [])), none: "No declared label clearly fits this email." },
          ),
        },
      },
      hooks: {
        async "agent:finish"({ message, result }) {
          if (message?.channel !== "gmail" || !result) return
          // SAFETY: The owned Jev choice or ordered-rule intercept produces the Labeller result contract.
          const output = result as LabellerResult
          const candidate = selectedLabel(output)
          const declared = candidate && candidate !== "none" && Object.hasOwn(labels, candidate) ? candidate : undefined
          const confidence = declared ? selectedConfidence(output) : undefined
          const label = confidence !== undefined && confidence >= minConfidence ? declared : undefined
          const currentLabelIds = message.data?.labelIds
          const currentLabels = Array.isArray(currentLabelIds) ? new Set(currentLabelIds) : undefined
          const addLabels: string[] = []
          const removeLabels: string[] = []
          if (relabel) {
            for (const name of Object.keys(labels)) {
              if (name !== label) removeLabels.push(name)
            }
          }
          if (!label) {
            if (removeLabels.length) await message.modify({ addLabels, currentLabelIds, removeLabels })
            return
          }
          addLabels.push(label)
          const rule = output.rule ? rules[output.rule] : undefined
          const selectedAction = { ...actions[label] }
          if (rule?.label === label) Object.assign(selectedAction, explicitAction(rule))
          if (selectedAction.archive && (!currentLabels || currentLabels.has("INBOX"))) removeLabels.push("INBOX")
          if (selectedAction.read && (!currentLabels || currentLabels.has("UNREAD"))) removeLabels.push("UNREAD")
          if (selectedAction.star && (!currentLabels || !currentLabels.has("STARRED"))) addLabels.push("STARRED")
          const shouldTrash = Boolean(selectedAction.trash && trashEnabled)
          if (shouldTrash && (addLabels.length || removeLabels.length)) {
            if (!currentLabels || !currentLabels.has("TRASH")) addLabels.push("TRASH")
            if ((!currentLabels || currentLabels.has("INBOX")) && !removeLabels.includes("INBOX")) removeLabels.push("INBOX")
          }
          if (addLabels.length || removeLabels.length) {
            await message.modify({ addLabels, currentLabelIds, removeLabels })
          }
          else if (shouldTrash) {
            await message.trash()
          }
        },
      },
    })
  },
})

export interface CleanupLabellerOptions {
  /** Move the matches to Trash. Without it, or while the Agent has `dryRun: true` or `trashEnabled: false`, the function only lists them. */
  apply?: boolean
  /** Runtime Context for Server Env and Cloudflare bindings. Omit it outside a host request. */
  runtime?: AgentRuntimeContext
}

export interface LabellerCleanupRuleResult {
  /** IDs of the matching messages, at most 500 per rule. */
  messageIds: string[]
  /** Gmail search query of the rule. */
  query: string
  rule: string
  /** IDs of messages confirmed moved to Trash when `applied` is true; empty when not applied. */
  trashedIds: string[]
}

export interface CleanupLabellerResult {
  applied: boolean
  rules: LabellerCleanupRuleResult[]
}

const cleanupLimit = 500
const cleanupTrashConcurrency = 4
const trashConcurrency = 5
const trashBatchMinimum = 3
const messageList = v.object({ messages: v.optional(v.array(v.object({ id: v.string() }))) })

async function trashMessages(client: GmailClient, ids: string[]): Promise<string[]> {
  if (ids.length >= trashBatchMinimum) {
    try {
      await client({ method: "POST", path: "messages/batchModify", body: { ids, addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] } })
      return [...ids]
    }
    catch (error) {
      if (!isRuntimeRecord(error) || (error.status !== 400 && error.status !== 404)) throw error
    }
  }
  const trashed: string[] = []
  for (let start = 0; start < ids.length; start += trashConcurrency) {
    const batch = await Promise.all(ids.slice(start, start + trashConcurrency).map(async (id) => {
      try {
        await client({ method: "POST", path: `messages/${encodeURIComponent(id)}/trash` })
        return id
      }
      catch (error) {
        if (!isRuntimeRecord(error) || error.status !== 404) throw error
        return undefined
      }
    }))
    for (const id of batch) {
      if (id !== undefined) trashed.push(id)
    }
  }
  return trashed
}

/**
 * Runs the Labeller's `cleanup` rules on its Gmail Channel, at most 500 messages per rule.
 * Call it from a daily Schedule: each run continues with the matches that remain.
 */
export async function cleanupLabeller(agent: LabellerAgent, options: CleanupLabellerOptions = {}): Promise<CleanupLabellerResult> {
  const channel = agent.channels?.gmail
  if (!channel) throw labellerErrorDiagnostics.PRESETS_LABELLER_CLEANUP_AGENT_INVALID()
  const apply = options.apply === true && agent.options.dryRun === false && agent.options.trashEnabled === true
  const rules = Object.entries(agent.options.cleanup)
  if (!rules.length) return { applied: apply, rules: [] }
  const client = await gmailClient(channel, options.runtime ? { runtime: options.runtime } : {})
  const pages: LabellerCleanupRuleResult[] = await Promise.all(rules.map(async ([rule, { label, olderThan }]) => {
    const query = `label:"${label}" older_than:${olderThan}d -is:starred -in:trash`
    const page = v.parse(messageList, await client({ method: "GET", path: "messages", query: { fields: "messages(id)", includeSpamTrash: true, maxResults: cleanupLimit, q: query } }))
    return { messageIds: (page.messages ?? []).map(message => message.id), query, rule, trashedIds: [] }
  }))
  if (apply) {
    const nonEmpty = pages.filter(page => page.messageIds.length > 0)
    let nextIndex = 0
    let firstError: unknown
    let failed = false
    const workerCount = Math.min(cleanupTrashConcurrency, nonEmpty.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (!failed && nextIndex < nonEmpty.length) {
        const page = nonEmpty[nextIndex++]!
        try {
          page.trashedIds = await trashMessages(client, page.messageIds)
        }
        catch (error) {
          if (!failed) {
            failed = true
            firstError = error
          }
          return
        }
      }
    }))
    if (failed) throw firstError
  }
  return { applied: apply, rules: pages }
}
