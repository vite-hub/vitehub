/**
 * Exchanges an OIDC identity token for short-lived cloud credentials: AWS STS `AssumeRoleWithWebIdentity`, Google STS
 * token exchange with optional service account impersonation, and a Microsoft Entra client assertion.
 *
 * Invariants:
 * - The identity token is read again for each exchange and never kept.
 * - A credential is kept until less than five minutes remain, or less than the lifetime that the caller asks for.
 * - Callers that ask at the same time share one exchange, except with `shareExchange: false`.
 * - An error names the host and the HTTP status only. It never holds a token, a key, or a response body.
 */

export interface AwsCredentials {
  accessKeyId: string
  /** Milliseconds since the epoch. */
  expiresAt: number
  secretAccessKey: string
  sessionToken: string
}

export interface OidcAccessToken {
  accessToken: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

export type GoogleAccessToken = OidcAccessToken

/** Returns a credential that stays valid for at least `minLifetime` seconds, or five minutes without it. */
export type CredentialSource<T> = (minLifetime?: number) => Promise<T>

export interface OidcExchangeOptions {
  /** Makes the error of a failed exchange, from the caller's diagnostics catalog. */
  fail: (message: string) => Error
  fetch?: typeof globalThis.fetch
  /** Clock in milliseconds, for tests. */
  now?: () => number
  /** Pass `false` on Cloudflare Workers, where a request cannot wait for the I/O of another one. Defaults to `true`. */
  shareExchange?: boolean
  /** The OIDC identity token. Read for each exchange. */
  token: () => Promise<string>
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

export interface EntraClientAssertionOptions extends OidcExchangeOptions {
  /** Application (client) ID of the app registration that trusts the OIDC issuer. */
  clientId: string
  /** For example `https://storage.azure.com/.default`. */
  scope: string
  tenantId: string
}

const RENEW_MARGIN = 5 * 60
const CLOUD_PLATFORM = "https://www.googleapis.com/auth/cloud-platform"

function renewing<T extends { expiresAt: number }>(now: () => number, { shareExchange = true }: OidcExchangeOptions, exchange: () => Promise<T>): CredentialSource<T> {
  let current: T | undefined
  let pending: Promise<T> | undefined
  return async (minLifetime = 0) => {
    const needed = Math.max(minLifetime, RENEW_MARGIN) * 1000
    if (current && current.expiresAt - now() >= needed) return current
    const renew = async () => current = await exchange()
    if (!shareExchange) return await renew()
    pending ||= renew().finally(() => {
      pending = undefined
    })
    return await pending
  }
}

async function post({ fail, fetch = globalThis.fetch }: OidcExchangeOptions, url: string, init: RequestInit, reason: string): Promise<Response> {
  const { host } = new URL(url)
  let response: Response
  try {
    response = await fetch(url, { ...init, method: "POST", redirect: "manual" })
  }
  catch {
    throw fail(`${reason} (${host}).`)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw fail(`${reason} (${host}, HTTP ${response.status}).`)
  }
  return response
}

function xmlField(xml: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]+)</${name}>`).exec(xml)?.[1]
}

/** A region must stay within one DNS label of the AWS endpoint. */
export function isAwsRegionName(region: string): boolean {
  return /^[a-z0-9-]+$/.test(region)
}

/** AWS credentials for a role that trusts the OIDC issuer, renewed before they expire. */
export function awsWebIdentityCredentials(options: AwsWebIdentityOptions): CredentialSource<AwsCredentials> {
  if (options.region !== undefined && !isAwsRegionName(options.region)) throw options.fail("AWS STS requires an AWS region name.")
  const now = options.now ?? Date.now
  const url = options.region ? `https://sts.${options.region}.amazonaws.com/` : "https://sts.amazonaws.com/"
  return renewing(now, options, async () => {
    const body = new URLSearchParams({
      Action: "AssumeRoleWithWebIdentity",
      DurationSeconds: String(options.durationSeconds ?? 3600),
      RoleArn: options.roleArn,
      RoleSessionName: options.sessionName ?? "vitehub",
      Version: "2011-06-15",
      WebIdentityToken: await options.token(),
    })
    const response = await post(options, url, { body, headers: { accept: "application/xml" } }, "AWS STS refused the OIDC token")
    const xml = await response.text()
    const accessKeyId = xmlField(xml, "AccessKeyId")
    const secretAccessKey = xmlField(xml, "SecretAccessKey")
    const sessionToken = xmlField(xml, "SessionToken")
    const expiresAt = Date.parse(xmlField(xml, "Expiration") ?? "")
    if (!accessKeyId || !secretAccessKey || !sessionToken || Number.isNaN(expiresAt)) {
      throw options.fail(`AWS STS returned no credentials (${new URL(url).host}).`)
    }
    return { accessKeyId, expiresAt, secretAccessKey, sessionToken }
  })
}

async function readAccessToken(options: OidcExchangeOptions, response: Response, provider: string, host: string, now: number): Promise<OidcAccessToken> {
  const body: unknown = await response.json().catch(() => undefined)
  const record = typeof body === "object" && body !== null ? body : {}
  const accessToken = Reflect.get(record, "access_token") ?? Reflect.get(record, "accessToken")
  const expiresIn = Number(Reflect.get(record, "expires_in"))
  const expireTime = Reflect.get(record, "expireTime")
  const expiresAt = Number.isFinite(expiresIn) ? now + expiresIn * 1000 : Date.parse(typeof expireTime === "string" ? expireTime : "")
  if (typeof accessToken !== "string" || !accessToken || Number.isNaN(expiresAt)) {
    throw options.fail(`${provider} returned no access token (${host}).`)
  }
  return { accessToken, expiresAt }
}

/** A Google OAuth access token from Workload Identity Federation, renewed before it expires. */
export function googleWorkloadIdentityToken(options: GoogleWorkloadIdentityOptions): CredentialSource<GoogleAccessToken> {
  const now = options.now ?? Date.now
  const scopes = options.scopes ?? [CLOUD_PLATFORM]
  const stsUrl = "https://sts.googleapis.com/v1/token"
  return renewing(now, options, async () => {
    const federated = await readAccessToken(options, await post(options, stsUrl, {
      body: JSON.stringify({
        audience: `//iam.googleapis.com/${options.workloadIdentityProvider}`,
        grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
        requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
        scope: options.serviceAccount ? CLOUD_PLATFORM : scopes.join(" "),
        subjectToken: await options.token(),
        subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      }),
      headers: { "content-type": "application/json" },
    }, "Google STS refused the OIDC token"), "Google", "sts.googleapis.com", now())
    if (!options.serviceAccount) return federated
    const url = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(options.serviceAccount)}:generateAccessToken`
    return await readAccessToken(options, await post(options, url, {
      body: JSON.stringify({ lifetime: "3600s", scope: scopes }),
      headers: { "authorization": `Bearer ${federated.accessToken}`, "content-type": "application/json" },
    }, "Google IAM refused to impersonate the service account"), "Google", "iamcredentials.googleapis.com", now())
  })
}

/** A Microsoft Entra access token for an app registration that trusts the OIDC issuer, renewed before it expires. */
export function entraClientAssertionToken(options: EntraClientAssertionOptions): CredentialSource<OidcAccessToken> {
  const now = options.now ?? Date.now
  const host = "login.microsoftonline.com"
  return renewing(now, options, async () => {
    const body = new URLSearchParams({
      client_assertion: await options.token(),
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_id: options.clientId,
      grant_type: "client_credentials",
      scope: options.scope,
    })
    const url = `https://${host}/${encodeURIComponent(options.tenantId)}/oauth2/v2.0/token`
    return await readAccessToken(options, await post(options, url, { body }, "Microsoft Entra refused the OIDC token"), "Microsoft Entra", host, now())
  })
}
