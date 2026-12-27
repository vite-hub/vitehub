/**
 * The value of a flag for one user. Order: a stored rule without conditions (a kill switch, or on for everyone), then
 * the user's own choice when the flag has `userChoice: true`, then a stored rule with conditions, then the default in
 * code. The conditions of a rule are OR. A stored rule or choice whose value is not a value of the flag counts as
 * absent, so a flag that changed its `values` never returns a value that the code does not know.
 */
import * as v from "valibot"

import type { AnyFlag, FlagContext, FlagExplanation, FlagRule, FlagUser } from "./types.ts"

const ruleSchema = v.strictObject({
  value: v.union([v.boolean(), v.string()]),
  users: v.optional(v.array(v.string())),
  roles: v.optional(v.array(v.string())),
  percent: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(100))),
})

const bucketEncoder = new TextEncoder()
const emptyRoles: readonly string[] = []
const ruleJsonCacheLimit = 256
const ruleJsonCache = new Map<string, CompiledFlagRule>()
const compiledRulesByRaw = new WeakMap<object, CompiledFlagRule>()

export interface CompiledFlagRule {
  raw: unknown
  rule: FlagRule | undefined
  usersSet: ReadonlySet<string> | undefined
  rolesSet: ReadonlySet<string> | undefined
}

export function parseCachedFlagRuleJson(rawJson: string): CompiledFlagRule {
  const cached = ruleJsonCache.get(rawJson)
  if (cached) {
    ruleJsonCache.delete(rawJson)
    ruleJsonCache.set(rawJson, cached)
    return cached
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawJson)
  }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    raw = undefined
  }
  let rule: FlagRule | undefined
  let usersSet: ReadonlySet<string> | undefined
  let rolesSet: ReadonlySet<string> | undefined
  if (typeof raw === "object" && raw !== null) {
    const result = v.safeParse(ruleSchema, raw)
    if (result.success) {
      rule = result.output
      usersSet = rule.users ? new Set(rule.users) : undefined
      rolesSet = rule.roles ? new Set(rule.roles) : undefined
    }
  }
  const entry: CompiledFlagRule = { raw, rule, usersSet, rolesSet }
  if (ruleJsonCache.size >= ruleJsonCacheLimit) {
    const oldest = ruleJsonCache.keys().next().value
    if (oldest !== undefined) ruleJsonCache.delete(oldest)
  }
  ruleJsonCache.set(rawJson, entry)
  if (typeof raw === "object" && raw !== null) compiledRulesByRaw.set(raw, entry)
  return entry
}

/** Whether a value is a value of the flag. */
export function isFlagValue(flag: AnyFlag, value: unknown): value is boolean | string {
  return flag.values ? typeof value === "string" && flag.values.includes(value) : typeof value === "boolean"
}

/** A rule of the flag, or `undefined` when the value has another shape or a value that the flag does not have. */
export function parseFlagRule(flag: AnyFlag, value: unknown, options?: { coerceBoolean: boolean }): FlagRule | undefined {
  const result = v.safeParse(ruleSchema, value)
  if (result.success && options?.coerceBoolean && !flag.values) {
    const { value } = result.output
    if (value === "true" || value === "false") result.output.value = value === "true"
  }
  if (!result.success || !isFlagValue(flag, result.output.value)) return undefined
  return result.output
}

/** Whether a rule has a condition. A rule without one applies to everyone. */
export function hasConditions(rule: FlagRule): boolean {
  return rule.users !== undefined || rule.roles !== undefined || rule.percent !== undefined
}

export function readUserRoles(user: FlagUser | null): readonly string[] {
  if (!user) return emptyRoles
  const roles: unknown = user.role
  if (typeof roles !== "string" || !roles) return emptyRoles
  return roles.split(",").map(role => role.trim()).filter(Boolean)
}

/** The bucket of a user, 0 to 9999, from FNV-1a over `flag:userId`. The same user gets the same bucket on each host. */
export function percentBucket(flag: string, userId: string): number {
  let hash = 0x811C9DC5
  for (const byte of bucketEncoder.encode(`${flag}:${userId}`)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash % 10_000
}

function matchedCondition(
  name: string,
  rule: FlagRule,
  user: FlagUser | null,
  roles?: readonly string[],
  usersSet?: ReadonlySet<string>,
  rolesSet?: ReadonlySet<string>,
): "users" | "roles" | "percent" | undefined {
  if (!user) return undefined
  if (usersSet ? usersSet.has(user.id) : rule.users?.includes(user.id)) return "users"
  if (rolesSet ? rolesSet.size > 0 : rule.roles?.length) {
    const currentRoles = roles ?? readUserRoles(user)
    if (rolesSet ? currentRoles.some(role => rolesSet.has(role)) : rule.roles!.some(role => currentRoles.includes(role))) return "roles"
  }
  if (rule.percent !== undefined && percentBucket(name, user.id) / 100 < rule.percent) return "percent"
  return undefined
}

function defaultValue(flag: AnyFlag, context: FlagContext): boolean | string {
  return typeof flag.default === "function" ? flag.default(context) : flag.default
}

function resolveCompiledRule(flag: AnyFlag, storedRule: unknown, compiled?: CompiledFlagRule): {
  rule: FlagRule | undefined
  usersSet: ReadonlySet<string> | undefined
  rolesSet: ReadonlySet<string> | undefined
} {
  const entry = compiled ?? (typeof storedRule === "object" && storedRule !== null ? compiledRulesByRaw.get(storedRule) : undefined)
  if (entry) {
    if (!entry.rule || !isFlagValue(flag, entry.rule.value)) return { rule: undefined, usersSet: undefined, rolesSet: undefined }
    return { rule: entry.rule, usersSet: entry.usersSet, rolesSet: entry.rolesSet }
  }
  if (storedRule === undefined) return { rule: undefined, usersSet: undefined, rolesSet: undefined }
  return { rule: parseFlagRule(flag, storedRule), usersSet: undefined, rolesSet: undefined }
}

export function evaluateFlagValue(
  name: string,
  flag: AnyFlag,
  storedRule: unknown,
  storedChoice: unknown,
  user: FlagUser | null,
  roles?: readonly string[],
  compiled?: CompiledFlagRule,
): boolean | string {
  const { rule, usersSet, rolesSet } = resolveCompiledRule(flag, storedRule, compiled)
  if (rule && !hasConditions(rule)) return rule.value
  const choice = flag.userChoice && user && isFlagValue(flag, storedChoice) ? storedChoice : undefined
  if (choice !== undefined) return choice
  if (rule && matchedCondition(name, rule, user, roles, usersSet, rolesSet)) return rule.value
  return defaultValue(flag, { user })
}

/** The value of one flag for one user, with its source. `storedRule` and `storedChoice` are the raw stored values. */
export function evaluateFlag(
  name: string,
  flag: AnyFlag,
  storedRule: unknown,
  storedChoice: unknown,
  user: FlagUser | null,
  options?: { compiled?: CompiledFlagRule, roles?: readonly string[] },
): FlagExplanation {
  const { rule, usersSet, rolesSet } = resolveCompiledRule(flag, storedRule, options?.compiled)
  const choice = flag.userChoice && user && isFlagValue(flag, storedChoice) ? storedChoice : undefined
  const base = { flag: name, rule: rule ? structuredClone(rule) : null, choice: choice ?? null }
  if (rule && !hasConditions(rule)) return { ...base, value: rule.value, source: "everyone" }
  if (choice !== undefined) return { ...base, value: choice, source: "choice" }
  const condition = rule && matchedCondition(name, rule, user, options?.roles, usersSet, rolesSet)
  if (rule && condition) return { ...base, value: rule.value, source: condition }
  return { ...base, value: defaultValue(flag, { user }), source: "default" }
}
