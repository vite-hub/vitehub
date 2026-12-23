import { quotasDiagnostics } from "./errors.ts"

import type { DefineQuotasOptions, QuotaMeter, QuotasDefinition } from "./types.ts"

const namePattern = /^[A-Za-z][\w]*$/
const periods = new Set(["hour", "day", "month"])

function invalid(message: string): Error {
  return quotasDiagnostics.QUOTAS_DEFINITION_INVALID({ message: `[vitehub] defineQuotas(): ${message}` })
}

/**
 * The meters and plans of the app. Put it in `server/quotas.ts` as the default export, then call `quotas.reserve()`
 * from `vite-hub/quotas` before the work.
 */
export function defineQuotas<const TMeters extends Record<string, QuotaMeter>, const TPlan extends string>(options: DefineQuotasOptions<TMeters, TPlan>): QuotasDefinition<TMeters, TPlan> {
  const meters = Object.entries(options?.meters ?? {})
  if (!meters.length) throw invalid("`meters` must have one or more meters.")
  for (const [name, meter] of meters) {
    if (!namePattern.test(name)) throw invalid(`The meter ${JSON.stringify(name)} needs a name of letters, digits, and underscores that starts with a letter.`)
    const per: unknown = Reflect.get(Object(meter), "per")
    const current: unknown = Reflect.get(Object(meter), "current")
    if ((per === undefined) === (typeof current !== "function")) throw invalid(`The meter \`${name}\` must set one of \`per\` or \`current\`.`)
    if (per !== undefined && !periods.has(String(per))) throw invalid(`The meter \`${name}\` has \`per: ${JSON.stringify(per)}\`. Use "hour", "day", or "month".`)
  }
  const plans = Object.entries(options.plans ?? {})
  if (!plans.length) throw invalid("`plans` must have one or more plans.")
  for (const [plan, limits] of plans) {
    for (const [name] of meters) {
      const limit: unknown = Reflect.get(Object(limits), name)
      if (limit === undefined) throw invalid(`The plan \`${plan}\` has no limit for the meter \`${name}\`. Set a number, or \`null\` for no limit.`)
      if (limit !== null && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0)) throw invalid(`The plan \`${plan}\` has the limit ${JSON.stringify(limit)} for \`${name}\`. Use a whole number of 0 or more, or \`null\`.`)
    }
    for (const name of Object.keys(Object(limits))) {
      if (!Object.hasOwn(options.meters, name)) throw invalid(`The plan \`${plan}\` has a limit for \`${name}\`, but no meter has that name.`)
    }
  }
  if (typeof options.plan !== "function") throw invalid("`plan` must be a function that returns the plan of a subject.")
  return { "~quotas": true, meters: options.meters, plans: options.plans, plan: options.plan }
}

export function isQuotasDefinition(value: unknown): value is QuotasDefinition {
  return Boolean(value) && typeof value === "object" && Reflect.get(Object(value), "~quotas") === true
}
