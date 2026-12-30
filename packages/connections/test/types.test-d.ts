import type { Result, ResultError } from "@vite-hub/runtime"
import type { ConnectionsErrorCode } from "../src/index.ts"
import { describe, expectTypeOf, it } from "vitest"

import { aws } from "../src/aws.ts"
import { defineConnection } from "../src/definition.ts"
import { isConnectionError } from "../src/errors.ts"
import { googleCloud } from "../src/google-cloud.ts"
import { google } from "../src/google.ts"
import { useConnection } from "../src/runtime/state.ts"

import type { GmailClassificationLabelFieldValue, GmailClassificationLabelValue, GmailDraft, GmailLabel, GmailMessagePartBody, GmailMethods } from "../src/google.ts"
import type { ConnectionsCatalogCode } from "../src/errors.ts"
import type { ConnectionAccessRule } from "../src/index.ts"
import type { ConnectionDefinitionName } from "../src/registry-types.ts"
import type { ConnectionClient, ConnectionDefinition, ConnectionFetchInit, ConnectionInstancesDefinition, ConnectionMethod, ConnectionProvider, ConnectionRequestPolicy, ConnectionStatus } from "../src/types.ts"

const connection = defineConnection({
  access: {
    "agent:labeller": { read: true, write: "approve" },
    "schedule:gmail": { read: true, write: ["gmail.users.messages.modify"] },
  },
  api: { gmail: ["users.labels.*", "users.messages.get", "users.messages.list", "users.messages.modify"] },
  provider: google({ clientId: "id", clientSecret: () => "secret" }),
  scopes: ["https://www.googleapis.com/auth/gmail.modify"],
})

type Client = typeof connection extends ConnectionDefinition<infer TApis, infer TSelection> ? ConnectionClient<TApis, TSelection> : never
declare const client: Client

const keyed = defineConnection({
  instances: ["acme", "beta"],
  definition: tenant => ({
    access: { "agent:support": { read: true, write: ["fetch"], approve: false } },
    provider: { authorizationEndpoint: `https://${tenant}.example.com/authorize`, clientId: "id", id: "portal", mcp: `https://${tenant}.example.com/mcp`, tokenEndpoint: `https://${tenant}.example.com/token` },
    scopes: ["openid"],
  }),
})

declare global {
  interface ViteHubConnectionDefinitionModules {
    typeTest: { default: typeof connection }
    keyedTest: { default: typeof keyed }
  }
}

type Data<TResult> = TResult extends [undefined, infer TData] ? TData : never

it("types the codes of client calls and fetch", () => {
  expectTypeOf<ConnectionsErrorCode>().toEqualTypeOf<
    | "CONNECTIONS_APPROVAL_REQUIRED"
    | "CONNECTIONS_DENIED"
    | "CONNECTIONS_INVALID_INPUT"
    | "CONNECTIONS_NEEDS_RECONNECT"
    | "CONNECTIONS_NOT_CONNECTED"
    | "CONNECTIONS_OIDC_EXCHANGE_FAILED"
    | "CONNECTIONS_ORIGIN_NOT_ALLOWED"
    | "CONNECTIONS_PROVIDER_FAILED"
    | "CONNECTIONS_UNAVAILABLE"
  >()
  expectTypeOf(useConnection("typeTest").fetch).returns.toEqualTypeOf<Promise<Result<Response, ConnectionsErrorCode>>>()
})

describe("Connection types", () => {
  it("requires the Gmail history start ID", () => {
    type Params = GmailMethods["users.history.list"]["params"]
    expectTypeOf<Params["startHistoryId"]>().toEqualTypeOf<string>()
    const valid: Params = { userId: "me", startHistoryId: "123" }
    // @ts-expect-error Gmail requires the history start ID.
    const missing: Params = { userId: "me" }
    expectTypeOf(valid).toEqualTypeOf<Params>()
    expectTypeOf(missing).toEqualTypeOf<Params>()
  })

  it("declares only serializable fetch bodies", () => {
    expectTypeOf<Parameters<Client["fetch"]>[1]>().toEqualTypeOf<ConnectionFetchInit | undefined>()
    const text: ConnectionFetchInit = { body: "label=INBOX", method: "POST" }
    expectTypeOf(text.body).toEqualTypeOf<string | undefined>()
    // @ts-expect-error Integrity is not dispatched or replayed by Connections.
    const integrity: ConnectionFetchInit = { integrity: "sha256-example" }
    // @ts-expect-error Cache policy is not part of the Connection fetch contract.
    const cache: ConnectionFetchInit = { cache: "no-store" }
    // @ts-expect-error Referrer policy is not part of the Connection fetch contract.
    const referrer: ConnectionFetchInit = { referrerPolicy: "no-referrer" }
    expectTypeOf(integrity).toEqualTypeOf<ConnectionFetchInit>()
    expectTypeOf(cache).toEqualTypeOf<ConnectionFetchInit>()
    expectTypeOf(referrer).toEqualTypeOf<ConnectionFetchInit>()
    // @ts-expect-error Encode form parameters to a string before dispatch.
    const form: ConnectionFetchInit = { body: new URLSearchParams() }
    // @ts-expect-error Multipart bodies cannot be persisted for approval replay.
    const multipart: ConnectionFetchInit = { body: new FormData() }
    expectTypeOf(form).toEqualTypeOf<ConnectionFetchInit>()
    expectTypeOf(multipart).toEqualTypeOf<ConnectionFetchInit>()
  })

  it("requires Gmail classification label identifiers in request bodies", () => {
    expectTypeOf<GmailClassificationLabelFieldValue>().toEqualTypeOf<{ fieldId: string, selection?: string }>()
    expectTypeOf<GmailClassificationLabelValue>().toEqualTypeOf<{ fields?: GmailClassificationLabelFieldValue[], labelId: string }>()
  })
  it("exposes only selected methods", () => {
    expectTypeOf(client.gmail.users.labels.list).toBeFunction()
    expectTypeOf(client.gmail.users.messages.modify).toBeFunction()
    // @ts-expect-error users.messages.send is not selected.
    expectTypeOf(client.gmail.users.messages.send).toBeFunction()
  })

  it("types the Gmail methods that mail automation uses", async () => {
    const kept: Array<keyof GmailMethods> = [
      "users.drafts.create", "users.getProfile", "users.history.list", "users.labels.list", "users.messages.attachments.get",
      "users.messages.get", "users.messages.list", "users.messages.modify", "users.settings.filters.create", "users.threads.list",
    ]
    void kept
    const every = defineConnection({ provider: google({ clientId: "id", clientSecret: "secret" }), scopes: [] })
    type EveryClient = typeof every extends ConnectionDefinition<infer TApis, infer TSelection> ? ConnectionClient<TApis, TSelection> : never
    const gmail = ({} as EveryClient).gmail
    const [, attachment] = await gmail.users.messages.attachments.get({ userId: "me", messageId: "m1", id: "a1" })
    expectTypeOf(attachment).toEqualTypeOf<GmailMessagePartBody | undefined>()
    const [, draft] = await gmail.users.drafts.create({ userId: "me", requestBody: { message: { raw: "cmF3" } } })
    expectTypeOf(draft).toEqualTypeOf<GmailDraft | undefined>()
    // @ts-expect-error id is required.
    await gmail.users.messages.attachments.get({ userId: "me", messageId: "m1" })
  })

  it("types method input and response", async () => {
    const [error, labels] = await client.gmail.users.labels.list({ userId: "me" })
    if (error) {
      expectTypeOf(error.code).toEqualTypeOf<ConnectionsErrorCode>()
      // @ts-expect-error A config code throws. It is not in the returned union.
      void (error.code === "CONNECTIONS_NOT_FOUND")
      return
    }
    expectTypeOf(labels.labels).toEqualTypeOf<GmailLabel[] | undefined>()
    await client.gmail.users.messages.modify({ id: "m1", requestBody: { addLabelIds: ["L1"] }, userId: "me" })
    // @ts-expect-error userId is required.
    await client.gmail.users.messages.modify({ id: "m1" })
  })

  it("includes skipped writes when dry run may be enabled", async () => {
    const normal = useConnection("typeTest")
    const dryRun = useConnection("typeTest", { dryRun: true })
    const conditional = useConnection("typeTest", { dryRun: true as boolean })
    type NormalResult = Data<Awaited<ReturnType<typeof normal.gmail.users.messages.modify>>>
    expectTypeOf<Data<Awaited<ReturnType<typeof dryRun.gmail.users.messages.modify>>>>().toEqualTypeOf<NormalResult | undefined>()
    expectTypeOf<Data<Awaited<ReturnType<typeof conditional.gmail.users.messages.modify>>>>().toEqualTypeOf<NormalResult | undefined>()
    expectTypeOf<Awaited<ReturnType<typeof normal.gmail.users.labels.list>>>().toEqualTypeOf<Awaited<ReturnType<typeof client.gmail.users.labels.list>>>()
    type NormalRead = Awaited<ReturnType<typeof normal.gmail.users.labels.list>>
    expectTypeOf<Awaited<ReturnType<typeof dryRun.gmail.users.labels.list>>>().toEqualTypeOf<NormalRead>()
    expectTypeOf<Awaited<ReturnType<typeof conditional.gmail.users.labels.list>>>().toEqualTypeOf<NormalRead>()
    const [, result] = await dryRun.gmail.users.messages.modify({ id: "m1", userId: "me" })
    // @ts-expect-error A skipped write has no provider response.
    expectTypeOf(result.id).toBeString()
  })

  it("matches catalog method effects for dry-run reads and bodyless writes", () => {
    type Signature = { body: never, params: object, response: { id: string } }
    type Read = ConnectionMethod<Signature & { method: "GET" }, true>
    type Head = ConnectionMethod<Signature & { method: "HEAD" }, true>
    type Options = ConnectionMethod<Signature & { method: "OPTIONS" }, true>
    expectTypeOf<Data<Awaited<ReturnType<Read>>>>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Data<Awaited<ReturnType<Head>>>>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<Data<Awaited<ReturnType<Options>>>>().toEqualTypeOf<{ id: string }>()
  })

  it("checks access patterns", () => {
    defineConnection({
      access: {
        // @ts-expect-error unknown method.
        server: { write: ["gmail.users.messages.explode"] },
      },
      provider: google({ clientId: "id", clientSecret: "secret" }),
      scopes: [],
    })
    defineConnection({
      access: { server: { write: ["gmail.users.messages.*", "fetch"] } },
      provider: google({ clientId: "id", clientSecret: "secret" }),
      scopes: [],
    })
  })

  it("rejects unknown API selections", () => {
    defineConnection({
      // @ts-expect-error unknown method.
      api: { gmail: ["users.nothing"] },
      provider: google({ clientId: "id", clientSecret: "secret" }),
      scopes: [],
    })
  })

  it("makes account and apis optional for OAuth providers", () => {
    expectTypeOf<undefined>().toMatchTypeOf<ConnectionProvider["account"]>()
    expectTypeOf<undefined>().toMatchTypeOf<ConnectionProvider["apis"]>()
    const oidc = defineConnection({
      access: { server: { read: true, write: ["fetch"] } },
      provider: {
        authorizationEndpoint: "https://auth.example.com/authorize",
        clientId: "client-id",
        id: "example",
        identityScopes: ["openid", "email"],
        tokenEndpoint: "https://auth.example.com/token",
      },
      scopes: ["profile"],
    })
    expectTypeOf(oidc).toMatchTypeOf<ConnectionDefinition>()
  })
  it("accepts the mcp access preset and returns the status", () => {
    const mcp = defineConnection({
      access: { "agent:support": "mcp", "server": { read: true } },
      provider: { authorizationEndpoint: "https://auth.example.com/authorize", clientId: "client-id", id: "example", mcp: "https://mcp.example.com/mcp", tokenEndpoint: "https://auth.example.com/token" },
      scopes: [],
    })
    expectTypeOf(mcp).toMatchTypeOf<ConnectionDefinition>()
    defineConnection({
      // @ts-expect-error The only access preset is `"mcp"`.
      access: { "agent:support": "all" },
      provider: { authorizationEndpoint: "https://auth.example.com/authorize", clientId: "client-id", id: "example", tokenEndpoint: "https://auth.example.com/token" },
      scopes: [],
    })
    expectTypeOf(client.status).returns.toEqualTypeOf<Promise<Result<ConnectionStatus, ConnectionsErrorCode>>>()
  })

  it("takes Durations in the request policy", () => {
    expectTypeOf<{ timeout: "15s", retry: { delay: "250ms" } }>().toMatchTypeOf<ConnectionRequestPolicy>()
    expectTypeOf<{ timeout: 15_000 }>().not.toMatchTypeOf<ConnectionRequestPolicy>()
    expectTypeOf<{ rate: { limit: 5, perMs: 1000 } }>().not.toMatchTypeOf<ConnectionRequestPolicy>()
  })

  it("names each instance of a keyed Connection", () => {
    expectTypeOf(keyed).toMatchTypeOf<ConnectionInstancesDefinition<"acme" | "beta">>()
    expectTypeOf<Extract<ConnectionDefinitionName, `keyedTest${string}`>>().toEqualTypeOf<"keyedTest:acme" | "keyedTest:beta">()
    expectTypeOf(keyed.instances).toEqualTypeOf<readonly ("acme" | "beta")[]>()
    expectTypeOf<"keyedTest">().not.toMatchTypeOf<ConnectionDefinitionName>()
    expectTypeOf(useConnection("keyedTest:acme").fetch).toEqualTypeOf<(input: string | URL, init?: ConnectionFetchInit) => Promise<Result<Response, ConnectionsErrorCode>>>()
  })
})

it("needs a client id and endpoints, or an MCP endpoint to discover them from", () => {
  expectTypeOf<{ id: "portal", mcp: string }>().toMatchTypeOf<ConnectionProvider>()
  expectTypeOf<{ id: "portal", mcp: string, clientName: string }>().toMatchTypeOf<ConnectionProvider>()
  expectTypeOf<{ id: "crm", authorizationEndpoint: string, tokenEndpoint: string }>().not.toMatchTypeOf<ConnectionProvider>()
  expectTypeOf<{ id: "crm", authorizationEndpoint: string, tokenEndpoint: string, clientId: string, clientName: string }>().not.toMatchTypeOf<ConnectionProvider>()
})

describe("host-signed providers", () => {
  const origins = ["https://sqs.eu-west-1.amazonaws.com"]
  interface OrdersApi { "orders.get": { method: "GET", body: never, params: { id: string }, response: { id: string } } }

  it("accepts the options of one host", () => {
    type Aws = Parameters<typeof aws>[0]
    type Google = Parameters<typeof googleCloud>[0]
    expectTypeOf<{ binding: string, origins: string[] }>().toExtend<Aws>()
    expectTypeOf<{ origins: string[], region: string, roleArn: string }>().toExtend<Aws>()
    expectTypeOf<{ origins: string[], roleArn: string }>().not.toExtend<Aws>()
    expectTypeOf<{ binding: string, origins: string[], region: string, roleArn: string }>().not.toExtend<Aws>()
    expectTypeOf<{ binding: string, origins: string[] }>().toExtend<Google>()
    expectTypeOf<{ origins: string[], scopes: string[], serviceAccount: string, workloadIdentityProvider: string }>().toExtend<Google>()
    expectTypeOf<{ binding: string, origins: string[], serviceAccount: string }>().not.toExtend<Google>()
    expectTypeOf<{ origins: string[] }>().not.toExtend<Google>()
  })

  it("declares no scopes", () => {
    defineConnection({ provider: aws({ binding: "ORDERS_AWS", origins }) })
    // @ts-expect-error The role or the binding decides what the Connection may do.
    defineConnection({ provider: aws({ binding: "ORDERS_AWS", origins }), scopes: ["sqs"] })
  })

  it("types the methods of a catalog", () => {
    const orders = defineConnection({ api: { orders: ["orders.get"] }, provider: aws<{ orders: OrdersApi }>({ apis: { orders: { methods: { "orders.get": ["GET", "orders/{id}", false] }, rootUrl: "https://example.execute-api.eu-west-1.amazonaws.com/" } }, binding: "ORDERS_AWS", origins }) })
    expectTypeOf(orders).toExtend<ConnectionDefinition<{ orders: OrdersApi }>>()
  })
})

describe("Connection access rules", () => {
  it("accepts write: false", () => {
    expectTypeOf<{ read: true, write: false }>().toExtend<ConnectionAccessRule>()
    defineConnection({
      access: { "agent:reader": { read: true, write: false } },
      api: { gmail: ["users.messages.list"] },
      provider: google({ clientId: "id", clientSecret: () => "secret" }),
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    })
  })
})

describe("isConnectionError", () => {
  it("narrows to ResultError in a function that takes the codes", () => {
    function pick<TCode extends ConnectionsCatalogCode>(error: unknown, codes: readonly TCode[]): ResultError<TCode> | undefined {
      return isConnectionError(error, codes) ? error : undefined
    }
    expectTypeOf(pick(undefined, ["CONNECTIONS_DENIED"])).toEqualTypeOf<ResultError<"CONNECTIONS_DENIED"> | undefined>()
  })

  it("types the id of the waiting request, which an error from an earlier release does not have", () => {
    const error: unknown = undefined
    if (isConnectionError(error, ["CONNECTIONS_APPROVAL_REQUIRED"])) expectTypeOf(error.data?.approval).toEqualTypeOf<string | undefined>()
  })
})
