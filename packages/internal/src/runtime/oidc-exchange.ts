/**
 * Exchanges an OIDC identity token for short-lived cloud credentials: AWS STS `AssumeRoleWithWebIdentity`, and Google
 * STS token exchange with optional service account impersonation.
 *
 * Invariants:
 * - The identity token is read again for each exchange and never kept.
 * - A credential is kept until less than five minutes remain, or less than the lifetime that the caller asks for.
 * - Callers that ask at the same time share one exchange.
 * - An error names the host and the HTTP status only. It never holds a token, a key, or a response body.
 */

export interface AwsCredentials {
  accessKeyId: string
  /** Milliseconds since the epoch. */
  expiresAt: number
  secretAccessKey: string
  sessionToken: string
}

export interface GoogleAccessToken {
  accessToken: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

/** Returns a credential that stays valid for at least `minLifetime` seconds, or five minutes without it. */
export type CredentialSource<T> = (minLifetime?: number) => Promise<T>

export interface OidcExchangeOptions {
  fetch?: typeof globalThis.fetch
  /** Clock in milliseconds, for tests. */
  now?: () => number
  /** The OIDC identity token. Read for each exchange. */
  token: () => Promise<string | undefined>
}

export interface AwsWebIdentityOptions extends OidcExchangeOptions {
  /** Session length in seconds. The role must allow it. Defaults to 3600. */
  durationSeconds?: number
  /** STS region. Defaults to the global endpoint. */
  region?: string
  roleArn: string
  sessionName?: string
}

export interface GoogleWorkloadIdentityOptions extends OidcExchangeOptions {
  /** Defaults to `https://www.googleapis.com/auth/cloud-platform`. */
  scopes?: string[]
  /** Service account to impersonate with the federated token. */
  serviceAccount?: string
  /** `projects/<NUMBER>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVIDER>`. */
  workloadIdentityProvider: string
}

/** Thrown when an exchange fails. The message holds the host and the status only. */
export class OidcExchangeError extends Error {
  override name = "OidcExchangeError"
  constructor(readonly host: string, readonly status: number | undefined, reason: string) {
    super(`${reason} (${host}${status === undefined ? "" : `, HTTP ${status}`}).`)
  }
}

const RENEW_MARGIN = 5 * 60
const CLOUD_PLATFORM = "https://www.googleapis.com/auth/cloud-platform"

function renewing<T extends { expiresAt: number }>(now: () => number, exchange: () => Promise<T>): CredentialSource<T> {
  let current: T | undefined
  let pending: Promise<T> | undefined
  return async (minLifetime = 0) => {
    const needed = Math.max(minLifetime, RENEW_MARGIN) * 1000
    if (current && current.expiresAt - now() >= needed) return current
    pending ||= exchange().then((value) => {
      current = value
      return value
    }).finally(() => {
      pending = undefined
    })
    return await pending
  }
}

async function identityToken(options: OidcExchangeOptions, host: string): Promise<string> {
  const token = await options.token()
  if (!token) throw new OidcExchangeError(host, undefined, "No OIDC token is available to exchange")
  return token
}

async function post(fetch: typeof globalThis.fetch, url: string, init: RequestInit, reason: string): Promise<Response> {
  const host = new URL(url).host
  let response: Response
  try {
    response = await fetch(url, { ...init, method: "POST" })
  }
  catch {
    throw new OidcExchangeError(host, undefined, reason)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new OidcExchangeError(host, response.status, reason)
  }
  return response
}

function xmlField(xml: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]+)</${name}>`).exec(xml)?.[1]
}

/** AWS credentials for a role that trusts the OIDC issuer, renewed before they expire. */
export function awsWebIdentityCredentials(options: AwsWebIdentityOptions): CredentialSource<AwsCredentials> {
  const fetch = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const url = options.region ? `https://sts.${options.region}.amazonaws.com/` : "https://sts.amazonaws.com/"
  const host = new URL(url).host
  return renewing(now, async () => {
    const body = new URLSearchParams({
      Action: "AssumeRoleWithWebIdentity",
      DurationSeconds: String(options.durationSeconds ?? 3600),
      RoleArn: options.roleArn,
      RoleSessionName: options.sessionName ?? "vitehub",
      Version: "2011-06-15",
      WebIdentityToken: await identityToken(options, host),
    })
    const response = await post(fetch, url, { body, headers: { accept: "application/xml" } }, "AWS STS refused the OIDC token")
    const xml = await response.text()
    const accessKeyId = xmlField(xml, "AccessKeyId")
    const secretAccessKey = xmlField(xml, "SecretAccessKey")
    const sessionToken = xmlField(xml, "SessionToken")
    const expiresAt = Date.parse(xmlField(xml, "Expiration") ?? "")
    if (!accessKeyId || !secretAccessKey || !sessionToken || Number.isNaN(expiresAt)) {
      throw new OidcExchangeError(host, response.status, "AWS STS returned no credentials")
    }
    return { accessKeyId, expiresAt, secretAccessKey, sessionToken }
  })
}

async function readGoogleToken(response: Response, host: string, now: number): Promise<GoogleAccessToken> {
  const body: unknown = await response.json().catch(() => undefined)
  const record = typeof body === "object" && body !== null ? body : {}
  const accessToken = Reflect.get(record, "access_token") ?? Reflect.get(record, "accessToken")
  const expiresIn = Number(Reflect.get(record, "expires_in"))
  const expireTime = Reflect.get(record, "expireTime")
  const expiresAt = Number.isFinite(expiresIn) ? now + expiresIn * 1000 : Date.parse(typeof expireTime === "string" ? expireTime : "")
  if (typeof accessToken !== "string" || !accessToken || Number.isNaN(expiresAt)) {
    throw new OidcExchangeError(host, response.status, "Google returned no access token")
  }
  return { accessToken, expiresAt }
}

/** A Google OAuth access token from Workload Identity Federation, renewed before it expires. */
export function googleWorkloadIdentityToken(options: GoogleWorkloadIdentityOptions): CredentialSource<GoogleAccessToken> {
  const fetch = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const scopes = options.scopes ?? [CLOUD_PLATFORM]
  const stsUrl = "https://sts.googleapis.com/v1/token"
  return renewing(now, async () => {
    const federated = await readGoogleToken(await post(fetch, stsUrl, {
      body: JSON.stringify({
        audience: `//iam.googleapis.com/${options.workloadIdentityProvider}`,
        grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
        requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
        scope: scopes.join(" "),
        subjectToken: await identityToken(options, "sts.googleapis.com"),
        subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      }),
      headers: { "content-type": "application/json" },
    }, "Google STS refused the OIDC token"), "sts.googleapis.com", now())
    if (!options.serviceAccount) return federated
    const url = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(options.serviceAccount)}:generateAccessToken`
    return await readGoogleToken(await post(fetch, url, {
      body: JSON.stringify({ lifetime: "3600s", scope: scopes }),
      headers: { "authorization": `Bearer ${federated.accessToken}`, "content-type": "application/json" },
    }, "Google IAM refused to impersonate the service account"), "iamcredentials.googleapis.com", now())
  })
}
