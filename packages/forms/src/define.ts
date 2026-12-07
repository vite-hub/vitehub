import { clientRateLimitIssue } from "@vite-hub/internal/runtime/client-rate-limit"

import { formsDiagnostics } from "./errors.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { DefineFormOptions, FormDefinition, FormSubmitAnswer } from "./types.ts"

const fieldPattern = /^[A-Za-z_][\w-]*$/

function invalid(message: string): Error {
  return formsDiagnostics.FORMS_C0001({ message: `[vitehub] defineForm(): ${message}` })
}

/**
 * A form that visitors fill in and the site owner reads: contact, feedback, "report a problem". The server checks the
 * origin, the size, a honeypot field, and a rate limit, then validates the body with `schema`, stores it, and sends
 * the notifications. Put it in `server/forms/<name>.ts` as the default export.
 */
export function defineForm<const TSchema extends StandardSchemaV1, TData extends FormSubmitAnswer = FormSubmitAnswer>(options: DefineFormOptions<TSchema, TData>): FormDefinition<TSchema, TData> {
  const standard: unknown = options?.schema?.["~standard"]
  if (!standard || typeof standard !== "object" || typeof Reflect.get(standard, "validate") !== "function") {
    throw invalid("`schema` must be a Standard Schema, such as a Valibot or Zod object schema.")
  }
  const { rateLimit, honeypot, maxBytes, notify } = options
  const rateLimitIssue = rateLimit === undefined || typeof rateLimit === "boolean" ? undefined : clientRateLimitIssue(rateLimit)
  if (rateLimitIssue) throw invalid(rateLimitIssue)
  if (typeof honeypot === "string" ? !fieldPattern.test(honeypot) : honeypot !== undefined && typeof honeypot !== "boolean") throw invalid("`honeypot` must be a field name, such as `website`.")
  const { authorize } = options
  if (authorize !== undefined && authorize !== true && typeof authorize !== "function") throw invalid("`authorize` must be `true` or a function.")
  if (maxBytes !== undefined && (!Number.isInteger(maxBytes) || maxBytes < 1024)) throw invalid("`maxBytes` must be a whole number of 1024 or more.")
  for (const origin of options.origins ?? []) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) throw invalid(`\`origins\` must hold origins such as \`https://example.com\`, not ${JSON.stringify(origin)}.`)
  }
  if (notify?.email) {
    const to = typeof notify.email.to === "string" ? [notify.email.to] : notify.email.to
    if (!to.length || to.some(address => !address.includes("@"))) throw invalid("`notify.email.to` must hold one or more email addresses.")
  }
  if (options.store === false && !notify?.email && !options.onSubmit) {
    throw invalid("With `store: false`, set `notify` or `onSubmit`, or the submissions go nowhere.")
  }
  return { "~form": true, options }
}

export function isFormDefinition(value: unknown): value is FormDefinition {
  return Boolean(value) && typeof value === "object" && Reflect.get(value as object, "~form") === true
}
