import { parseDuration } from "@vite-hub/runtime"
import * as v from "valibot"

import { apiKeyOrigin, isSafeEndpoint, isValidApiKeyProvider } from "./api-key.ts"
import { chatgptProviderSchema } from "./chatgpt.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import type { Duration } from "@vite-hub/runtime"
import type { ConnectionApiSelection, ConnectionDefinition, ConnectionInstancesDefinition } from "./types.ts"

const connectionValue = v.union([v.string(), v.function()])
const accessRuleSchema = v.union([v.literal("mcp"), v.pipe(v.unknown(), v.check(value => !Array.isArray(value)), v.object({
  read: v.optional(v.boolean()),
  mcpTools: v.optional(v.record(v.string(), v.union([v.literal("allow"), v.strictObject({ approve: v.pipe(v.string(), v.minLength(1)) })]))),
  write: v.optional(v.union([v.boolean(), v.literal("approve"), v.array(v.string())])),
  approve: v.optional(v.boolean()),
}))])
const apiCatalogsSchema = v.record(v.string(), v.object({
  rootUrl: v.string(),
  methods: v.record(v.string(), v.tuple([v.string(), v.string(), v.union([v.boolean(), v.literal("binary")])])),
  highRisk: v.optional(v.array(v.string())),
}))
const optionalEndpoint = v.optional(v.pipe(v.string(), v.check(isSafeEndpoint)))
const durationSchema = (option: string, zero = false) => v.custom<Duration>(value => {
  // SAFETY: parseDuration checks the input's type and syntax before using it as a duration.
  return parseDuration(value as Duration, `requests.${option}`) > 0 || zero
})
const requestsSchema = v.optional(v.strictObject({
  bucket: v.optional(v.pipe(v.string(), v.minLength(1))),
  rate: v.optional(v.union([
    v.strictObject({ interval: durationSchema("rate.interval") }),
    v.strictObject({ limit: v.pipe(v.number(), v.integer(), v.minValue(1)), per: durationSchema("rate.per") }),
  ])),
  retry: v.optional(v.strictObject({
    attempts: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    methods: v.optional(v.array(v.pipe(v.string(), v.regex(/^[A-Za-z]+$/)))),
    delay: v.optional(durationSchema("retry.delay", true)),
    on429: v.optional(v.strictObject({ minDelay: v.optional(durationSchema("retry.on429.minDelay", true)) })),
  })),
  timeout: v.optional(durationSchema("timeout")),
}))

const rulesSchema = {
  docs: v.optional(v.string()),
  api: v.optional(v.pipe(v.unknown(), v.check(value => !Array.isArray(value)), v.record(v.string(), v.optional(v.array(v.string()))))),
  access: v.optional(v.pipe(v.unknown(), v.check(value => !Array.isArray(value)), v.record(v.string(), accessRuleSchema))),
}
const oauthDefinitionSchema = v.looseObject({
  provider: v.pipe(
    v.looseObject({
      id: v.string(),
      authorizationEndpoint: v.optional(v.string()),
      issuer: optionalEndpoint,
      tokenEndpoint: v.optional(v.string()),
      clientId: v.optional(connectionValue),
      clientName: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(160))),
      clientSecret: v.optional(connectionValue),
      account: v.optional(v.function()),
      apis: v.optional(apiCatalogsSchema),
      mcp: optionalEndpoint,
      requests: requestsSchema,
    }),
    v.check(provider => !Object.hasOwn(provider, "kind")),
    v.check(provider => provider.mcp !== undefined || (provider.authorizationEndpoint !== undefined && provider.tokenEndpoint !== undefined && provider.clientId !== undefined && provider.clientName === undefined)),
  ),
  scopes: v.array(v.string()),
  ...rulesSchema,
})
const apiKeyDefinitionSchema = v.looseObject({
  provider: v.pipe(
    v.nonNullish(v.unknown()),
    v.check(provider => Object.prototype.hasOwnProperty.call(provider, "kind")),
    v.looseObject({
      kind: v.literal("api-key"),
      id: v.pipe(v.string(), v.regex(/^\S+$/)),
      header: v.string(),
      scheme: v.optional(v.string()),
      origins: v.array(v.string()),
      apis: apiCatalogsSchema,
      mcp: optionalEndpoint,
      requests: requestsSchema,
      fallback: v.optional(v.function()),
      verify: v.optional(v.function()),
    }),
    v.check(provider => isValidApiKeyProvider(provider)),
  ),
  scopes: v.optional(v.undefined()),
  ...rulesSchema,
})
const blueskyDefinitionSchema = v.looseObject({
  provider: v.pipe(
    v.nonNullish(v.unknown()),
    v.check(provider => Object.prototype.hasOwnProperty.call(provider, "kind")),
    v.strictObject({
      kind: v.literal("bluesky"),
      id: v.literal("bluesky"),
      handle: v.union([v.pipe(v.string(), v.minLength(1)), v.function()]),
      service: v.pipe(v.string(), v.check(value => apiKeyOrigin(value) === value)),
      apis: apiCatalogsSchema,
      requests: requestsSchema,
    }),
    v.check(provider => Object.values(provider.apis).every(catalog => URL.canParse(catalog.rootUrl) && new URL(catalog.rootUrl).origin === provider.service)),
  ),
  scopes: v.optional(v.undefined()),
  ...rulesSchema,
})
const federatedDefinitionSchema = v.looseObject({
  provider: v.pipe(
    v.nonNullish(v.unknown()),
    v.check(provider => Object.prototype.hasOwnProperty.call(provider, "kind")),
    v.strictObject({
      kind: v.literal("federated"),
      id: v.picklist(["aws", "azure", "google-cloud"]),
      origins: v.pipe(v.array(v.pipe(v.string(), v.check(value => apiKeyOrigin(value) === value))), v.minLength(1)),
      apis: apiCatalogsSchema,
      requests: requestsSchema,
      identity: v.string(),
      approvalContext: v.optional(v.string()),
      revokeAt: v.string(),
      connect: v.function(),
    }),
  ),
  scopes: v.optional(v.undefined()),
  ...rulesSchema,
})
const definitionSchema = v.pipe(
  v.union([oauthDefinitionSchema, apiKeyDefinitionSchema, blueskyDefinitionSchema, federatedDefinitionSchema, v.strictObject({
    provider: chatgptProviderSchema,
    access: v.record(v.string(), v.strictObject({ read: v.optional(v.boolean()) })),
    docs: v.optional(v.string()),
  })]),
  v.check(definition => ("mcp" in definition.provider && definition.provider.mcp !== undefined) || !Object.values(definition.access ?? {}).some(rule => rule === "mcp" || "mcpTools" in rule)),
)
const instancesSchema = v.strictObject({
  instances: v.pipe(v.array(v.pipe(v.string(), v.regex(/^[\w.-]{1,128}$/))), v.check(instances => new Set(instances).size === instances.length)),
  definition: v.function(),
})
/** Validate discovered and directly declared Connections with the same contract. */
export function isConnectionDefinition(value: unknown): value is ConnectionDefinition {
  return v.is(definitionSchema, value)
}

/** Whether a value is a keyed Connection Definition with `instances`. */
export function isConnectionInstances(value: unknown): value is ConnectionInstancesDefinition {
  return v.is(instancesSchema, value)
}

/**
 * Define a Connection. The file name under `server/connections/` is the Connection name.
 *
 * With `instances`, define one Connection per instance, for example one per tenant: each instance
 * is a Connection named `<name>:<instance>`, and `definition(instance)` returns its definition.
 */
export function defineConnection<
  const TApis extends object,
  const TSelection extends ConnectionApiSelection<TApis> = ConnectionApiSelection<TApis>,
  const TInstance extends string = never,
  const TDefinition extends ConnectionDefinition = never,
>(definition: ConnectionDefinition<TApis, TSelection> | ConnectionInstancesDefinition<TInstance, TDefinition>): [TInstance] extends [never]
  ? ConnectionDefinition<TApis, TSelection>
  : ConnectionInstancesDefinition<TInstance, TDefinition> {
  if (!isConnectionDefinition(definition) && !isConnectionInstances(definition)) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ problem: "definition" })
  // SAFETY: The validated input is returned unchanged; the conditional type names the member that it matched.
  return definition as [TInstance] extends [never] ? ConnectionDefinition<TApis, TSelection> : ConnectionInstancesDefinition<TInstance, TDefinition>
}
