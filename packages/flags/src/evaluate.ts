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

function userRoles(user: FlagUser): string[] {
  const roles: unknown = user.role
  return typeof roles === "string" ? roles.split(",").map(role => role.trim()).filter(Boolean) : []
}

/** The bucket of a user, 0 to 9999, from FNV-1a over `flag:userId`. The same user gets the same bucket on each host. */
export function percentBucket(flag: string, userId: string): number {
  let hash = 0x811C9DC5
  for (const byte of new TextEncoder().encode(`${flag}:${userId}`)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash % 10_000
}

function matchedCondition(name: string, rule: FlagRule, user: FlagUser | null): "users" | "roles" | "percent" | undefined {
  if (!user) return undefined
  if (rule.users?.includes(user.id)) return "users"
  const roles = userRoles(user)
  if (rule.roles?.some(role => roles.includes(role))) return "roles"
  if (rule.percent !== undefined && percentBucket(name, user.id) / 100 < rule.percent) return "percent"
  return undefined
}

function defaultValue(flag: AnyFlag, context: FlagContext): boolean | string {
  return typeof flag.default === "function" ? flag.default(context) : flag.default
}

/** The value of one flag for one user, with its source. `storedRule` and `storedChoice` are the raw stored values. */
export function evaluateFlag(name: string, flag: AnyFlag, storedRule: unknown, storedChoice: unknown, user: FlagUser | null): FlagExplanation {
  const rule = storedRule === undefined ? undefined : parseFlagRule(flag, storedRule)
  const choice = flag.userChoice && user && isFlagValue(flag, storedChoice) ? storedChoice : undefined
  const base = { flag: name, rule: rule ?? null, choice: choice ?? null }
  if (rule && !hasConditions(rule)) return { ...base, value: rule.value, source: "everyone" }
  if (choice !== undefined) return { ...base, value: choice, source: "choice" }
  const condition = rule && matchedCondition(name, rule, user)
  if (rule && condition) return { ...base, value: rule.value, source: condition }
  return { ...base, value: defaultValue(flag, { user }), source: "default" }
}
