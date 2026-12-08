import { githubHmacSignatureFormat, isViteHubBearerSecretEqual, isViteHubSecretEqual, stripeSignatureToleranceSeconds, verifyViteHubHmacSignature, verifyViteHubStripeSignature } from "@vite-hub/internal/secret"
import { parseDuration } from "@vite-hub/runtime"

import { readTrimmedString, serverEnv } from "./server-env.ts"

import type { Duration, MaybePromise } from "@vite-hub/runtime"

/** How an inbound webhook proves that the provider sent it. Channels and Agents use the same names. */
export type InboundWebhookSignature =
  | "bearer"
  | "token"
  | "github"
  | "stripe"
  | { type: "hmac-sha256", encoding?: "hex" | "base64", prefix?: string, secretEncoding?: "utf8" | "base64" }
  | { type: "stripe", tolerance?: Duration }

export interface VerifyInboundWebhookInput {
  signature: InboundWebhookSignature
  secret: string
  /** The value of the signature header. */
  header: string
  rawBody: Uint8Array<ArrayBuffer>
  /** When the request first arrived, in milliseconds, so a replay of a stored request is not expired. Defaults to now. */
  receivedAt?: number
}

/** The header that carries the signature, when the signature kind has a fixed one. */
export function inboundWebhookSignatureHeader(signature: InboundWebhookSignature): string | undefined {
  if (signature === "bearer") return "authorization"
  if (signature === "github") return "x-hub-signature-256"
  if (signature === "stripe" || (typeof signature === "object" && signature.type === "stripe")) return "stripe-signature"
  return undefined
}

/** Checks the signature of one inbound webhook request in constant time. It uses no Node API. */
export async function verifyInboundWebhook(input: VerifyInboundWebhookInput): Promise<boolean> {
  const { signature, secret, header, rawBody } = input
  if (signature === "bearer") return isViteHubBearerSecretEqual(header.trim(), secret)
  if (signature === "token") return isViteHubSecretEqual(header, secret)
  if (signature === "github") return await verifyViteHubHmacSignature(secret, header, rawBody, githubHmacSignatureFormat)
  if (signature === "stripe") return await verifyViteHubStripeSignature(secret, header, rawBody, { receivedAt: input.receivedAt, toleranceSeconds: stripeSignatureToleranceSeconds })
  if (signature.type === "stripe") {
    const toleranceSeconds = signature.tolerance === undefined ? stripeSignatureToleranceSeconds : parseDuration(signature.tolerance, "tolerance") / 1000
    return await verifyViteHubStripeSignature(secret, header, rawBody, { receivedAt: input.receivedAt, toleranceSeconds })
  }
  return await verifyViteHubHmacSignature(secret, header, rawBody, signature)
}

/**
 * The value of a server variable: Node's `process.env`, the Cloudflare bindings, and the values of `setEnv()` in app
 * tests. A webhook `secret` string names one.
 */
export function serverVariable(name: string): string | undefined {
  return readTrimmedString(serverEnv(), name)
}

/** A signature check that the app writes. It gets each secret in turn and the raw body. */
export interface InboundWebhookVerifier<TContext = undefined> {
  verify: (input: { context: TContext, header: string, rawBody: Uint8Array, request: Request, secret: string }) => MaybePromise<boolean>
}

/** A secret value: the text, a sealed Server Env secret, `false` to accept unsigned requests, or `undefined` for none. */
export type InboundWebhookSecretValue = string | { unseal: () => string } | false | undefined

/**
 * The secret of an inbound webhook. A string is the name of the server variable that holds it. A function or a
 * `{ resolve }` object returns the value for each request. A value with commas holds more than one secret, so a
 * rotated secret and the old one both pass.
 */
export type InboundWebhookSecret<TContext = undefined> =
  | InboundWebhookSecretValue
  | { resolve: (context: TContext) => MaybePromise<InboundWebhookSecretValue> }
  | ((context: TContext) => MaybePromise<InboundWebhookSecretValue>)

/** One way that a webhook route accepts requests. Without `signature`, `header` carries the secret itself. */
export interface InboundWebhookSource<TContext = undefined> {
  signature?: InboundWebhookSignature | InboundWebhookVerifier<TContext>
  /** The header that carries the signature. Each named `signature` has a default. */
  header?: string
  secret?: InboundWebhookSecret<TContext>
}

/**
 * Why a request did not pass. `secret-unset`: the secret resolved to nothing. `secret-invalid`: it is not a string.
 * `header-unset`: a secret is set but no header carries it. `header-missing`: the request has no signature header.
 * `unconfigured`: no source declares verification. `unverified`: no signature matched.
 */
export type InboundWebhookRejection = "header-missing" | "header-unset" | "secret-invalid" | "secret-unset" | "unconfigured" | "unverified"

export type InboundWebhookCheck<TSource> =
  | { verified: true, source?: TSource, unsigned?: true }
  | { verified: false, reason: InboundWebhookRejection, source?: TSource, header?: string }

export interface CheckInboundWebhookOptions<TContext> {
  context: TContext
  /** The body when the caller has read it already. */
  rawBody?: Uint8Array
  /** When the request first arrived, in milliseconds. Defaults to now. */
  receivedAt?: number
  /**
   * Lets a request pass unchecked when it carries no header of any source, and calls a custom verifier even when its
   * `header` is missing. Without it, such a request fails with the reason of the first source.
   */
  allowUnsigned?: boolean
}

function isVerifier<TContext>(signature: InboundWebhookSource<TContext>["signature"]): signature is InboundWebhookVerifier<TContext> {
  return typeof signature === "object" && "verify" in signature && typeof signature.verify === "function"
}

/** The header that a source reads: `header`, or the default of its named `signature`. */
export function inboundWebhookHeader<TContext>(source: InboundWebhookSource<TContext>): string | undefined {
  if (source.header !== undefined) return source.header
  if (source.signature === undefined || isVerifier(source.signature)) return undefined
  return inboundWebhookSignatureHeader(source.signature)
}

function secretText(value: unknown): unknown {
  return typeof value === "object" && value !== null && "unseal" in value && typeof value.unseal === "function" ? value.unseal() : value
}

/**
 * Resolves a webhook secret to its list of secrets. It returns `false` when verification is off, `undefined` when
 * no secret is set, and `null` when the value is not a string.
 */
export async function resolveInboundWebhookSecrets<TContext>(secret: InboundWebhookSecret<TContext>, context: TContext): Promise<string[] | false | undefined | null> {
  if (secret === undefined || secret === false) return secret
  const value = secretText(typeof secret === "string"
    ? serverVariable(secret)
    : typeof secret === "function"
      ? await secret(context)
      : "resolve" in secret && Object.hasOwn(secret, "resolve")
        ? await secret.resolve(context)
        : secret)
  if (value === false) return false
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return null
  const secrets = value.split(",").map(item => item.trim()).filter(Boolean)
  return secrets.length ? secrets : undefined
}

function rejected<TSource>(reason: InboundWebhookRejection, source?: TSource, header?: string): InboundWebhookCheck<TSource> {
  return { verified: false, reason, ...(source === undefined ? {} : { source }), ...(header === undefined ? {} : { header }) }
}

async function checkWithoutHeaders<TContext, TSource extends InboundWebhookSource<TContext>>(sources: readonly TSource[], context: TContext): Promise<InboundWebhookCheck<TSource>> {
  let unconfigured: TSource | undefined
  for (const source of sources) {
    const secrets = await resolveInboundWebhookSecrets(source.secret, context)
    const header = inboundWebhookHeader(source)
    if (secrets === null) return rejected("secret-invalid", source, header)
    if (secrets === false) return { verified: true, source, unsigned: true }
    if (secrets === undefined && source.signature === "bearer") return rejected("secret-unset", source, header)
    if (header === undefined) {
      if (secrets) return rejected("header-unset", source)
      if (source.secret !== undefined) return rejected("secret-unset", source)
      if (source.signature === undefined) unconfigured ??= source
      continue
    }
    return rejected(secrets ? "header-missing" : "secret-unset", source, header)
  }
  return unconfigured ? rejected("unconfigured", unconfigured) : rejected("unverified")
}

/**
 * Checks an inbound webhook request against each source in turn and returns the first one that passes. A source
 * passes when its secret is `false` or its signature matches one of its secrets. An unchecked acceptance sets
 * `unsigned: true`. Signatures are compared in constant time, and the body is read at most once.
 */
export async function checkInboundWebhook<TContext, TSource extends InboundWebhookSource<TContext>>(
  sources: readonly TSource[],
  request: Request,
  options: CheckInboundWebhookOptions<TContext>,
): Promise<InboundWebhookCheck<TSource>> {
  const { context } = options
  const targeted = sources.flatMap((source) => {
    const header = inboundWebhookHeader(source)
    const value = header === undefined ? null : request.headers.get(header)
    return value !== null || isVerifier(source.signature) ? [{ header, source, value }] : []
  })
  if (!targeted.length) return options.allowUnsigned ? { verified: true, unsigned: true } : await checkWithoutHeaders(sources, context)

  let body: Promise<Uint8Array> | undefined
  const readRawBody = async (): Promise<Uint8Array<ArrayBuffer>> => {
    if (options.rawBody) return Uint8Array.from(options.rawBody)
    body ??= request.clone().arrayBuffer().then(value => new Uint8Array(value))
    return Uint8Array.from(await body)
  }

  for (const { header, source, value } of targeted) {
    const secrets = await resolveInboundWebhookSecrets(source.secret, context)
    if (secrets === null) return rejected("secret-invalid", source, header)
    if (secrets === false) return { verified: true, source, unsigned: true }
    const { signature } = source
    if (isVerifier(signature)) {
      if (secrets === undefined && source.secret !== undefined) return rejected("secret-unset", source, header)
      if (header !== undefined && value === null && !options.allowUnsigned) return rejected("header-missing", source, header)
      for (const secret of secrets ?? [""]) {
        const rawBody = await readRawBody()
        if (await signature.verify({ context, header: value ?? "", rawBody, request: request.method === "GET" || request.method === "HEAD" ? request : new Request(request, { body: Uint8Array.from(rawBody), method: request.method }), secret })) return { verified: true, source }
      }
      continue
    }
    if (secrets === undefined || value === null) return rejected("secret-unset", source, header)
    const kind = signature ?? "token"
    const rawBody = kind === "bearer" || kind === "token" ? new Uint8Array(0) : await readRawBody()
    for (const secret of secrets) {
      if (await verifyInboundWebhook({ signature: kind, secret, header: value, rawBody, receivedAt: options.receivedAt })) return { verified: true, source }
    }
  }
  return rejected("unverified")
}
