import { isMediaScreens } from "./media/screens.ts"
import { defu } from "defu"
import { basename, normalize } from "pathe"

import { readEnv, trimmed } from "@vite-hub/internal/env"
import { normalizeHosting } from "@vite-hub/internal/hosting"
import { isPlainObject } from "@vite-hub/internal/object"
import { isAwsRegionName } from "@vite-hub/internal/runtime/oidc-exchange"

import type {
  BlobOptions,
  BlobStoreConfig,
  BlobStoresConfig,
  CloudflareR2BlobStoreConfig,
  CloudflareR2Jurisdiction,
  FsBlobStoreConfig,
  MinioBlobStoreConfig,
  NetlifyBlobsStoreConfig,
  ResolvedBlobModuleOptions,
  ResolvedBlobStoreSecrets,
  ResolvedBlobStoreConfig,
  ResolvedCloudflareR2BlobStoreConfig,
  ResolvedFsBlobStoreConfig,
  ResolvedMinioBlobStoreConfig,
  ResolvedVercelBlobStoreConfig,
  GcsBlobStoreConfig,
  S3BlobStoreConfig,
  SupabaseBlobStoreConfig,
  VercelBlobStoreConfig,
  BlobServeOptions,
} from "./types.ts"
import type { BlobImagesOptions } from "./media/types.ts"
import { blobErrorDiagnostics } from "./error-diagnostics.ts"
import { readBlobDownloadTimeout } from "./internal/download-timeout.ts"
import { assertAzureIdentityOptions } from "./internal/azure-identity-options.ts"
import { KEYLESS_S3_MAX_EXPIRES_IN } from "./internal/keyless-store.ts"
import { DEFAULT_BLOB_SERVE_ROUTE } from "./served.ts"
import { assertSeparateStoreLocations } from "./store-locations.ts"

export { DEFAULT_BLOB_SERVE_ROUTE }

export interface BlobResolutionInput {
  /** True for `vite dev`, where a store's `remote` switch applies. */
  dev?: boolean
  env?: Record<string, string | undefined>
  hosting?: string
  /** The integration picked the `driver` from the deployment preset, so `vite dev` treats it like an inferred store. */
  presetDriver?: boolean
}

export const MASKED_BLOB_RUNTIME_VALUE = "********"
const DEFAULT_MINIO_BUCKET = "vitehub-blob"
const DEFAULT_MINIO_ENDPOINT = "http://localhost:9000"
const DEFAULT_MINIO_REGION = "us-east-1"
const DEFAULT_NETLIFY_BLOBS_STORE = "vitehub-blob"
const MINIO_ACCESS_KEY_ENV = ["MINIO_ACCESS_KEY_ID", "MINIO_ACCESS_KEY", "MINIO_ROOT_USER", "AWS_ACCESS_KEY_ID"] as const
const MINIO_SECRET_KEY_ENV = ["MINIO_SECRET_ACCESS_KEY", "MINIO_SECRET_KEY", "MINIO_ROOT_PASSWORD", "AWS_SECRET_ACCESS_KEY"] as const

const S3_COMPATIBLE_OPTIONS = (prefix: string): BlobDriverOptions => ({
  options: ["bucket", "endpoint", "publicBaseUrl", "region"],
  secrets: { accessKeyId: `${prefix}_ACCESS_KEY_ID`, secretAccessKey: `${prefix}_SECRET_ACCESS_KEY` },
})

interface BlobDriverOptions {
  options: readonly string[]
  secrets: Record<string, string>
}

const BLOB_DRIVER_OPTIONS: Record<ResolvedBlobStoreConfig["driver"], BlobDriverOptions> = {
  azure: {
    options: ["accountName", "clientId", "container", "endpoint", "publicBaseUrl", "tenantId"],
    secrets: { accountKey: "AZURE_STORAGE_KEY", connectionString: "AZURE_STORAGE_CONNECTION_STRING", sasToken: "AZURE_STORAGE_SAS_TOKEN" },
  },
  "cloudflare": { ...S3_COMPATIBLE_OPTIONS("R2"), options: ["accountId", "binding", "bucketName", "jurisdiction", "publicBaseUrl"] },
  fs: { options: ["base", "urlBaseUrl"], secrets: {} },
  gcs: {
    options: ["binding", "bucket", "credentials.client_email", "keyFilename", "projectId", "publicBaseUrl", "serviceAccount", "workloadIdentityProvider"],
    secrets: { "credentials.private_key": "GCS_PRIVATE_KEY" },
  },
  minio: S3_COMPATIBLE_OPTIONS("MINIO"),
  "netlify-blobs": { options: ["consistency", "name", "siteID"], secrets: { token: "NETLIFY_AUTH_TOKEN" } },
  s3: {
    options: ["binding", "bucket", "endpoint", "publicBaseUrl", "region", "roleArn"],
    secrets: { "credentials.accessKeyId": "AWS_ACCESS_KEY_ID", "credentials.secretAccessKey": "AWS_SECRET_ACCESS_KEY", "credentials.sessionToken": "AWS_SESSION_TOKEN" },
  },
  "vercel": { options: ["access", "downloadTimeout"], secrets: { token: "BLOB_READ_WRITE_TOKEN" } },
}

const RESOLVED_STORE_OPTIONS = new Set(["driver", "localFallback", "secretEnv"])

const LAZY_R2_SECRETS = new Set(["accessKeyId", "secretAccessKey"])

function withOptionPath(target: Record<string, unknown>, [key, ...rest]: string[], value: string): Record<string, unknown> {
  if (!key) return target
  const current = target[key]
  return { ...target, [key]: rest.length ? withOptionPath(isPlainObject(current) ? current : {}, rest, value) : value }
}

function readStringOptions(value: Record<string, unknown>, prefix = ""): Array<[string, unknown]> {
  return Object.entries(value).flatMap(([key, option]): Array<[string, unknown]> => {
    if (!prefix && RESOLVED_STORE_OPTIONS.has(key)) return []
    const path = `${prefix}${key}`
    if (isPlainObject(option)) return readStringOptions(option, `${path}.`)
    return typeof option === "string" || Array.isArray(option) ? [[path, option]] : []
  })
}

function isCredentialUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return Boolean(url.username || url.password || url.search)
}

const listFormat = new Intl.ListFormat("en", { type: "conjunction" })

function hideConfiguredSecrets(
  store: ResolvedBlobStoreConfig,
  env: Record<string, string | undefined>,
  path: string,
): ResolvedBlobStoreConfig {
  const { options, secrets } = BLOB_DRIVER_OPTIONS[store.driver]
  const secretEnv: Record<string, string> = {}
  let hidden: Record<string, unknown> = { ...store }
  for (const [option, raw] of readStringOptions(hidden)) {
    const value = typeof raw === "string" ? raw.trim() : undefined
    if (value === "" || value === MASKED_BLOB_RUNTIME_VALUE) continue
    const example = secrets[option]
    const known = options.includes(option)
    if (known && value && !isCredentialUrl(value)) continue
    const reason = example
      ? `\`${path}.${option}\` is a literal credential`
      : known
        ? `\`${path}.${option}\` holds a credential, because it is a URL with a user name, password, or query`
        : `\`${path}.${option}\` is not a known option of the ${store.driver} driver, so ViteHub treats it as a credential`
    const names = value ? Object.keys(env).filter(name => trimmed(env[name]) === value).sort() : []
    if (names.length > 1) {
      throw blobErrorDiagnostics.BLOB_C0020({ message: `${reason}, and ${listFormat.format(names.map(name => `\`${name}\``))} hold its value at build time. ViteHub cannot tell which variable the config reads.` })
    }
    const [name] = names
    if (!name) {
      throw blobErrorDiagnostics.BLOB_C0019({ message: `${reason}: no variable in \`process.env\` holds its value when the Vite config loads. ViteHub does not write credentials into the build output. Read it from an env variable${example ? `, for example \`process.env.${example}\`` : ""}.` })
    }
    secretEnv[option] = name
    hidden = withOptionPath(hidden, option.split("."), MASKED_BLOB_RUNTIME_VALUE)
  }
  if (!Object.keys(secretEnv).length) return store
  // SAFETY: Only string options of the same driver changed to the mask, so the store keeps its driver-specific shape.
  return { ...hidden, secretEnv: { ...store.secretEnv, ...secretEnv } } as ResolvedBlobStoreConfig
}

/** Reads a credential from the env variable that `hideConfiguredSecrets()` recorded, or fails with `BLOB_RUNTIME_ENV_MISSING`. */
export function readBlobSecretEnv(env: Record<string, string | undefined>, name: string, option: string, driver: string): string {
  const value = readEnv(env, name)
  if (!value) {
    throw blobErrorDiagnostics.BLOB_RUNTIME_ENV_MISSING({ message: `Missing runtime environment variable \`${name}\` for the \`${option}\` option of the ${driver} Blob store.` })
  }
  return value
}

/**
 * Reads at runtime the credentials that `hideConfiguredSecrets()` replaced with an env variable name. It keeps the R2
 * HTTP credentials in `secretEnv`: the R2 driver reads them only without an active binding or to sign a URL.
 *
 * @example
 * resolveRuntimeBlobSecrets({ driver: "s3", bucket: "assets", credentials: { accessKeyId: "********", secretAccessKey: "********" }, secretEnv: { "credentials.accessKeyId": "S3_KEY", "credentials.secretAccessKey": "S3_SECRET" } }, process.env)
 * // { driver: "s3", bucket: "assets", credentials: { accessKeyId: process.env.S3_KEY, secretAccessKey: process.env.S3_SECRET } }
 */
export function resolveRuntimeBlobSecrets<TStore extends ResolvedBlobStoreConfig>(
  store: TStore,
  env: Record<string, string | undefined>,
): TStore {
  const { secretEnv, ...config } = store
  if (!secretEnv) return store
  const lazy: Record<string, string> = {}
  let resolved: Record<string, unknown> = config
  for (const [option, name] of Object.entries(secretEnv)) {
    if (store.driver === "cloudflare" && LAZY_R2_SECRETS.has(option)) lazy[option] = name
    else resolved = withOptionPath(resolved, option.split("."), readBlobSecretEnv(env, name, option, store.driver))
  }
  // SAFETY: Only the masked string options changed to their runtime values, so the store keeps its shape.
  return (Object.keys(lazy).length ? { ...resolved, secretEnv: lazy } : resolved) as TStore
}

function namedFsBase(folder: string, store: string): string {
  if (!/^[\w-]+(?:\.[\w-]+)*$/.test(store)) {
    throw blobErrorDiagnostics.BLOB_FS_DEFAULT_FOLDER_INVALID({ message: `Blob store ${JSON.stringify(store)} cannot form a folder name.` })
  }
  const stem = normalize(folder).replace(/\/+$/, "")
  const name = basename(stem)
  if (!name || name === "." || name === ".." || /^[a-z]:$/i.test(stem) || /^\/\/[^/]+\/[^/]+$/.test(stem)) {
    throw blobErrorDiagnostics.BLOB_FS_DEFAULT_FOLDER_INVALID({ message: "BLOB_FS_BASE must name a folder to derive a sibling folder for a named store." })
  }
  return `${stem}-${store}`
}

function resolveFsStore(
  config: Partial<FsBlobStoreConfig> = {},
  env: Record<string, string | undefined> = process.env,
  store = "default",
): ResolvedFsBlobStoreConfig {
  const urlBaseUrl = trimmed(config.urlBaseUrl)
  const folder = readEnv(env, "BLOB_FS_BASE") ?? ".vitehub/data/blob"
  return { base: trimmed(config.base) ?? (store === "default" ? folder : namedFsBase(folder, store)), driver: "fs", ...(urlBaseUrl ? { urlBaseUrl } : {}) }
}

const CLOUDFLARE_R2_JURISDICTIONS = { eu: true, fedramp: true, us: true } satisfies Record<CloudflareR2Jurisdiction, true>

function resolveCloudflareJurisdiction(
  value: unknown,
  env: Record<string, string | undefined>,
): CloudflareR2Jurisdiction | undefined {
  const source = value ?? readEnv(env, "R2_JURISDICTION", "CLOUDFLARE_R2_JURISDICTION")
  if (source === undefined) return
  const jurisdiction = trimmed(source)
  if (!jurisdiction || !Object.hasOwn(CLOUDFLARE_R2_JURISDICTIONS, jurisdiction)) {
    throw blobErrorDiagnostics.BLOB_C0014({ message: `Cloudflare R2 \`jurisdiction\` must be "eu", "fedramp", or "us". Received ${JSON.stringify(source)}.` })
  }
  // SAFETY: The own-property check above limits the value to a key of the jurisdiction record.
  return jurisdiction as CloudflareR2Jurisdiction
}

function resolveCloudflareStore(
  config: Partial<CloudflareR2BlobStoreConfig> = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedCloudflareR2BlobStoreConfig {
  return defu(
    {
      ...config,
      accountId: resolveBuildRuntimeValue(config.accountId, env, "R2_ACCOUNT_ID", "CLOUDFLARE_R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID"),
      accessKeyId: resolveBuildRuntimeValue(config.accessKeyId, env, "R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID"),
      binding: trimmed(config.binding),
      bucketName: trimmed(config.bucketName) ?? readEnv(env, "BLOB_BUCKET_NAME", "CLOUDFLARE_R2_BUCKET_NAME", "R2_BUCKET_NAME"),
      jurisdiction: resolveCloudflareJurisdiction(config.jurisdiction, env),
      secretAccessKey: resolveBuildRuntimeValue(config.secretAccessKey, env, "R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_SECRET_ACCESS_KEY"),
    },
    { binding: "BLOB", driver: "cloudflare" as const },
  )
}

function resolveVercelAccess(
  config: Partial<VercelBlobStoreConfig>,
  served: ResolvedBlobModuleOptions["serve"],
  path: string,
): ResolvedVercelBlobStoreConfig["access"] {
  if (config.access === "public" && served?.authorize) {
    throw blobErrorDiagnostics.BLOB_C0022({ message: `\`${path}.access\` is "public", but \`blob.serve\` requires \`authorize: true\` for this store. Anyone could read its objects from their public Vercel Blob URLs.` })
  }
  return config.access ?? served?.access ?? "private"
}

function resolveVercelStore(
  config: Partial<VercelBlobStoreConfig> = {},
  env: Record<string, string | undefined> = process.env,
  served?: ResolvedBlobModuleOptions["serve"],
  path = "blob",
): ResolvedVercelBlobStoreConfig {
  const token = resolveBuildRuntimeValue(config.token, env, "BLOB_READ_WRITE_TOKEN") ?? MASKED_BLOB_RUNTIME_VALUE
  return {
    ...config,
    access: resolveVercelAccess(config, served, path),
    driver: "vercel",
    token,
    ...(token === MASKED_BLOB_RUNTIME_VALUE && trimmed(config.token) ? { tokenFromConfig: true } : {}),
  }
}

function resolveNetlifyStore(
  config: Partial<NetlifyBlobsStoreConfig> = {},
): NetlifyBlobsStoreConfig {
  return {
    ...config,
    driver: "netlify-blobs",
    name: trimmed(config.name) ?? DEFAULT_NETLIFY_BLOBS_STORE,
  }
}

function resolveBuildRuntimeValue(
  configValue: string | undefined,
  env: Record<string, string | undefined>,
  ...envNames: string[]
): string | undefined {
  const explicit = trimmed(configValue)
  if (!explicit) return readEnv(env, ...envNames) ? MASKED_BLOB_RUNTIME_VALUE : undefined
  return envNames.some(name => trimmed(env[name]) === explicit) ? MASKED_BLOB_RUNTIME_VALUE : explicit
}

function resolveMinioStore(
  config: Partial<MinioBlobStoreConfig> = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedMinioBlobStoreConfig {
  return {
    ...config,
    accessKeyId: resolveBuildRuntimeValue(config.accessKeyId, env, ...MINIO_ACCESS_KEY_ENV),
    bucket: trimmed(config.bucket) ?? readEnv(env, "BLOB_BUCKET_NAME", "MINIO_BUCKET", "MINIO_BUCKET_NAME") ?? DEFAULT_MINIO_BUCKET,
    driver: "minio",
    endpoint: trimmed(config.endpoint) ?? readEnv(env, "MINIO_ENDPOINT") ?? DEFAULT_MINIO_ENDPOINT,
    forcePathStyle: config.forcePathStyle ?? true,
    region: trimmed(config.region) ?? readEnv(env, "MINIO_REGION", "AWS_REGION") ?? DEFAULT_MINIO_REGION,
    secretAccessKey: resolveBuildRuntimeValue(config.secretAccessKey, env, ...MINIO_SECRET_KEY_ENV),
  }
}

const NUXTHUB_S3_SECRET_ENV = { "credentials.accessKeyId": "S3_ACCESS_KEY_ID", "credentials.secretAccessKey": "S3_SECRET_ACCESS_KEY" }

function resolveS3EnvStore(env: Record<string, string | undefined>): (S3BlobStoreConfig & ResolvedBlobStoreSecrets) | undefined {
  const bucket = readEnv(env, "S3_BUCKET")
  if (!bucket || !readEnv(env, "S3_ACCESS_KEY_ID") || !readEnv(env, "S3_SECRET_ACCESS_KEY")) return
  const endpoint = readEnv(env, "S3_ENDPOINT")
  const region = readEnv(env, "S3_REGION")
  return {
    bucket,
    credentials: { accessKeyId: MASKED_BLOB_RUNTIME_VALUE, secretAccessKey: MASKED_BLOB_RUNTIME_VALUE },
    driver: "s3",
    ...(endpoint ? { endpoint } : {}),
    ...(region ? { region } : {}),
    secretEnv: { ...NUXTHUB_S3_SECRET_ENV },
  }
}

/** The build has NuxtHub's `S3_*` variables, so a store without a `driver` uses that bucket. */
export function hasS3BlobEnv(env: Record<string, string | undefined>): boolean {
  return resolveS3EnvStore(env) !== undefined
}

function resolveSupabaseStore(store: SupabaseBlobStoreConfig, env: Record<string, string | undefined>, path: string): S3BlobStoreConfig & ResolvedBlobStoreSecrets {
  const project = readEnv(env, "SUPABASE_URL")?.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/)?.[1]
  const endpoint = trimmed(store.endpoint) ?? readEnv(env, "SUPABASE_S3_ENDPOINT") ?? (project && `https://${project}.storage.supabase.co/storage/v1/s3`)
  const region = trimmed(store.region) ?? readEnv(env, "SUPABASE_S3_REGION")
  const bucket = trimmed(store.bucket)
  const invalid = (setting: string) => blobErrorDiagnostics.BLOB_SUPABASE_CONFIG_INVALID({ message: `${path} needs a Supabase Storage ${setting}.` })
  if (!bucket) throw invalid("bucket")
  if (!endpoint || !URL.canParse(endpoint) || !/^https?:/.test(endpoint)) throw invalid("S3 endpoint (SUPABASE_S3_ENDPOINT)")
  if (!region) throw invalid("region (SUPABASE_S3_REGION)")
  return {
    ...store,
    bucket,
    credentials: { accessKeyId: MASKED_BLOB_RUNTIME_VALUE, secretAccessKey: MASKED_BLOB_RUNTIME_VALUE },
    driver: "s3",
    endpoint,
    forcePathStyle: true,
    region,
    secretEnv: { "credentials.accessKeyId": "SUPABASE_S3_ACCESS_KEY_ID", "credentials.secretAccessKey": "SUPABASE_S3_SECRET_ACCESS_KEY" },
  }
}

function assertS3CredentialsShape(store: S3BlobStoreConfig, path: string): void {
  for (const option of ["accessKeyId", "secretAccessKey", "sessionToken"]) {
    if (!Object.hasOwn(store, option)) continue
    throw blobErrorDiagnostics.BLOB_C0023({ message: `\`${path}.${option}\` is not an option of the s3 driver. Set \`${path}.credentials.${option}\` instead.` })
  }
}

function assertKeylessOptions(store: S3BlobStoreConfig | GcsBlobStoreConfig, path: string): void {
  const identities = store.driver === "s3" ? ["binding", "roleArn"] as const : ["binding", "workloadIdentityProvider"] as const
  const set = identities.filter(option => Reflect.get(store, option) !== undefined)
  const invalid = (message: string) => blobErrorDiagnostics.BLOB_KEYLESS_OPTIONS_INVALID({ message: `\`${path}\` ${message}` })
  const blank = set.find(option => !trimmed(Reflect.get(store, option)))
  if (blank) throw invalid(`requires a non-empty \`${blank}\`.`)
  if (store.driver === "gcs" && store.serviceAccount !== undefined && !trimmed(store.serviceAccount)) {
    throw invalid("requires a non-empty `serviceAccount`.")
  }
  if (store.driver === "gcs" && store.serviceAccount !== undefined && store.workloadIdentityProvider === undefined) {
    throw invalid("sets `serviceAccount` without `workloadIdentityProvider`. A Cloudflare binding names its service account in the Wrangler config.")
  }
  if (!set.length) return
  if (set.length > 1) throw invalid(`sets both \`${set[0]}\` and \`${set[1]}\`. Use \`binding\` on Cloudflare and \`${set[1]}\` on Vercel.`)
  const conflict = ["credentials", "keyFilename", "endpoint", "forcePathStyle"].find(option => Reflect.get(store, option) !== undefined)
  if (conflict) throw invalid(`sets \`${conflict}\` with \`${set[0]}\`. A store without stored keys reaches the provider host with the OIDC identity only.`)
  if (store.driver === "s3") {
    if (!store.region) throw invalid(`sets \`${set[0]}\` without \`region\`. Set the region of the bucket.`)
    if (!isAwsRegionName(store.region)) throw invalid("requires an AWS region name.")
    if (!store.bucket || !/^[a-z0-9.-]+$/.test(store.bucket)) throw invalid("requires an S3 bucket name.")
  }
  if (store.driver === "s3" && store.roleArn && (store.defaultUrlExpiresIn ?? 0) > KEYLESS_S3_MAX_EXPIRES_IN) {
    throw invalid(`sets \`defaultUrlExpiresIn\` above ${KEYLESS_S3_MAX_EXPIRES_IN} with \`roleArn\`. Temporary AWS credentials sign a URL for at most ${KEYLESS_S3_MAX_EXPIRES_IN} seconds.`)
  }
}

function resolveExplicitStore(
  store: BlobStoreConfig,
  env: Record<string, string | undefined>,
  served: ResolvedBlobModuleOptions["serve"],
  path: string,
  name = "default",
) {
  switch (store.driver) {
    case "cloudflare":
      return resolveCloudflareStore(store, env)
    case "fs":
      return resolveFsStore(store, env, name)
    case "minio":
      return resolveMinioStore(store, env)
    case "netlify-blobs":
      return resolveNetlifyStore(store)
    case "vercel":
      return resolveVercelStore(store, env, served, path)
    case "supabase":
      return resolveSupabaseStore(store, env, path)
    case "s3":
      assertS3CredentialsShape(store, path)
      assertKeylessOptions(store, path)
      return store
    case "gcs":
      assertKeylessOptions(store, path)
      return store
    case "azure":
      assertAzureIdentityOptions(store, path)
      return store
    default: {
      // SAFETY: The invalid driver branch reads only the driver field for diagnostics, without using it as a supported driver.
      const driver = (store as { driver: unknown }).driver
      throw blobErrorDiagnostics.BLOB_C0001({ driver: JSON.stringify(driver) ?? String(driver) })
    }
  }
}

const blobDriverOptions: Record<BlobStoreConfig["driver"], readonly string[]> = {
  "azure": ["accountKey", "accountName", "clientId", "connectionString", "container", "defaultUrlExpiresIn", "endpoint", "managedIdentity", "publicBaseUrl", "sasToken", "tenantId"],
  "cloudflare": ["accessKeyId", "accountId", "binding", "bucketName", "defaultUrlExpiresIn", "jurisdiction", "publicBaseUrl", "secretAccessKey"],
  "fs": ["base", "urlBaseUrl"],
  "gcs": ["binding", "bucket", "credentials", "defaultUrlExpiresIn", "keyFilename", "projectId", "publicBaseUrl", "serviceAccount", "workloadIdentityProvider"],
  "minio": ["accessKeyId", "bucket", "defaultUrlExpiresIn", "endpoint", "forcePathStyle", "publicBaseUrl", "region", "secretAccessKey"],
  "netlify-blobs": ["consistency", "deployScoped", "name", "siteID", "token"],
  "s3": ["binding", "bucket", "credentials", "defaultUrlExpiresIn", "endpoint", "forcePathStyle", "publicBaseUrl", "region", "roleArn"],
  "supabase": ["bucket", "defaultUrlExpiresIn", "endpoint", "publicBaseUrl", "region"],
  "vercel": ["access", "allowOverwrite", "downloadTimeout", "token"],
}

const inferredBlobStoreOptions: Partial<Record<BlobStoreConfig["driver"], readonly string[]>> = {
  "cloudflare": ["binding", "bucketName", "jurisdiction"],
  "netlify-blobs": ["name"],
}

function assertKnownBlobStoreKeys(store: object, driver: BlobStoreConfig["driver"] | undefined, path: string, extra: readonly string[] = [], inferredKeys: readonly string[] = []): void {
  if (driver === "vercel" && Reflect.get(store, "downloadTimeout") !== undefined) readBlobDownloadTimeout(Reflect.get(store, "downloadTimeout"), `${path}.downloadTimeout`)
  const known = new Set(["driver", "remote", ...extra, ...(driver ? blobDriverOptions[driver] : inferredKeys)])
  const key = Object.keys(store).find(name => !known.has(name) && Reflect.get(store, name) !== undefined)
  if (key === undefined) return
  const drivers = (Object.keys(blobDriverOptions) as BlobStoreConfig["driver"][]).filter(name => blobDriverOptions[name].includes(key))
  throw blobErrorDiagnostics.BLOB_UNKNOWN_STORE_OPTION({ drivers, driver, key, path })
}

const moduleOptions = ["images", "serve"]


function normalizeServeHeaders(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return
  if (!isPlainObject(value)) throw blobErrorDiagnostics.BLOB_C0002({ message: "`blob.serve.headers` must be a plain object." })

  const entries = Object.entries(value)
  for (const [name, headerValue] of entries) {
    if (typeof headerValue !== "string") throw blobErrorDiagnostics.BLOB_C0003({ message: "`blob.serve.headers` values must be strings." })
    try {
      new Headers({ [name]: headerValue })
    }
    catch {
      throw blobErrorDiagnostics.BLOB_C0004({ message: `\`blob.serve.headers\` contains an invalid HTTP header: ${JSON.stringify(name)}.` })
    }
  }
  return Object.fromEntries(entries) as Record<string, string>
}

function normalizeServeOptions(value: false | BlobServeOptions | undefined): ResolvedBlobModuleOptions["serve"] {
  if (value === undefined || value === false) return
  if (!isPlainObject(value)) {
    throw blobErrorDiagnostics.BLOB_C0005({ message: `\`blob.serve\` must be a plain object that says who may read the files. Received ${JSON.stringify(value)}.` })
  }
  if (value.authorize !== undefined && value.authorize !== true && value.authorize !== false) {
    throw blobErrorDiagnostics.BLOB_C0012({ message: "`blob.serve.authorize` must be a boolean. Export an `authorize` function from `server/blob.ts` for per-request rules." })
  }
  if ("public" in value) {
    throw blobErrorDiagnostics.BLOB_C0021({ message: "`blob.serve.public` is not an option. Set `access: \"public\"` to serve the files to anyone." })
  }
  const authorize: unknown = value.authorize
  if (authorize === false) {
    throw blobErrorDiagnostics.BLOB_C0021({ message: "`blob.serve.authorize: false` does not make the route public. Set `access: \"public\"` to serve the files to anyone, or `authorize: true` to require sign-in." })
  }
  if (value.access !== undefined && value.access !== "public") {
    throw blobErrorDiagnostics.BLOB_C0021({ message: `\`blob.serve.access\` must be "public". Received ${JSON.stringify(value.access)}. Set \`authorize: true\` to require sign-in.` })
  }
  if (value.access && value.authorize) {
    throw blobErrorDiagnostics.BLOB_C0021({ message: "`blob.serve` sets both `access: \"public\"` and `authorize: true`. Choose one." })
  }
  if (!value.access && !value.authorize) {
    throw blobErrorDiagnostics.BLOB_C0021({ message: "`blob.serve` does not say who may read the files. The serve route sends every object of the store, so set `access: \"public\"` or `authorize: true`." })
  }
  if (value.anonymous !== undefined && value.anonymous !== true && value.anonymous !== false) {
    throw blobErrorDiagnostics.BLOB_C0016({ message: "`blob.serve.anonymous` must be a boolean." })
  }
  if (value.anonymous && !value.authorize) {
    throw blobErrorDiagnostics.BLOB_C0016({ message: "`blob.serve.anonymous` requires `blob.serve.authorize: true`. An `access: \"public\"` route already serves signed-out callers." })
  }
  const headers = normalizeServeHeaders(value.headers)
  return {
    ...(value.access ? { access: "public" } : {}),
    ...(value.anonymous ? { anonymous: true } : {}),
    ...(value.authorize ? { authorize: true } : {}),
    ...(headers ? { headers } : {}),
    route: trimmed(value.route) || DEFAULT_BLOB_SERVE_ROUTE,
    store: trimmed(value.store) || "default",
    ...(trimmed(value.publicBaseUrl) ? { publicBaseUrl: trimmed(value.publicBaseUrl) } : {}),
  }
}

const imageTransformers = ["auto", "cloudflare-images", "passthrough", "photon", "sharp"]

function normalizeImagesOptions(value: unknown): ResolvedBlobModuleOptions["images"] {
  if (value === undefined || value === false) return value
  const invalid = (message: string) => blobErrorDiagnostics.BLOB_C0015({ message })
  if (!isPlainObject(value)) throw invalid("`blob.images` must be false or a plain object.")
  // SAFETY: `value` is a plain object, and each field below is checked before it is copied.
  const { binding, maxPixels, onUpload, screens, quality, sizes, transformer } = value as BlobImagesOptions
  const images: BlobImagesOptions = {}
  if (onUpload !== undefined) {
    if (typeof onUpload !== "boolean") throw invalid("blob.images.onUpload must be true or false.")
    images.onUpload = onUpload
  }
  if (screens !== undefined) {
    if (!isMediaScreens(screens)) throw invalid("blob.images.screens must have 1 to 8 named, distinct widths from 1 to 10000.")
    images.screens = screens
  }
  if (transformer !== undefined) {
    if (!imageTransformers.includes(transformer)) throw invalid(`\`blob.images.transformer\` must be one of ${imageTransformers.join(", ")}.`)
    images.transformer = transformer
  }
  if (binding !== undefined) {
    if (!trimmed(binding)) throw invalid("`blob.images.binding` must be a non-empty Cloudflare binding name.")
    images.binding = trimmed(binding)
  }
  if (maxPixels !== undefined) {
    if (transformer !== "photon") throw invalid("`blob.images.maxPixels` sets the source limit of the photon transformer. Set `blob.images.transformer` to \"photon\", or remove `maxPixels`.")
    if (!Number.isSafeInteger(maxPixels) || maxPixels < 1) throw invalid("`blob.images.maxPixels` must be a positive integer, such as 6000000.")
    images.maxPixels = maxPixels
  }
  if (quality !== undefined) {
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw invalid("`blob.images.quality` must be an integer from 1 to 100.")
    images.quality = quality
  }
  if (sizes !== undefined) {
    if (!Array.isArray(sizes) || !sizes.length || !sizes.every(size => Number.isInteger(size) && size >= 1 && size <= 10_000)) {
      throw invalid("`blob.images.sizes` must be a non-empty array of integers from 1 to 10000.")
    }
    images.sizes = [...new Set(sizes)].sort((left, right) => left - right)
  }
  return images
}

function servedRoute(serve: ResolvedBlobModuleOptions["serve"], store: string): ResolvedBlobModuleOptions["serve"] {
  return serve?.store === store ? serve : undefined
}

function assertServeStore(
  serve: ResolvedBlobModuleOptions["serve"],
  stores: Record<string, ResolvedBlobModuleOptions["store"]>,
): void {
  if (!serve || Object.hasOwn(stores, serve.store)) return
  throw blobErrorDiagnostics.BLOB_C0006({ message: `\`blob.serve.store\` must reference a configured Blob store: ${JSON.stringify(serve.store)}.` })
}

function createResolvedConfig(
  env: Record<string, string | undefined>,
  configuredStore: ResolvedBlobModuleOptions["store"],
  configuredStores?: Record<string, ResolvedBlobModuleOptions["store"]>,
  serve?: ResolvedBlobModuleOptions["serve"],
  images?: ResolvedBlobModuleOptions["images"],
): ResolvedBlobModuleOptions {
  const stores = configuredStores && Object.fromEntries(Object.entries(configuredStores).map(([name, store]) => [name, hideConfiguredSecrets(store, env, `blob.stores.${name}`)]))
  if (stores) assertSeparateStoreLocations(stores, env, MASKED_BLOB_RUNTIME_VALUE)
  const store = stores?.default ?? hideConfiguredSecrets(configuredStore, env, "blob")
  assertServeStore(serve, stores ? { default: store, ...stores } : { default: store })
  const shared = { ...(serve ? { serve } : {}), ...(images === undefined ? {} : { images }) }
  return stores
    ? { store, stores: { default: store, ...stores }, ...shared }
    : { store, ...shared }
}

function withoutModuleOptions(store: BlobStoreConfig): BlobStoreConfig {
  const copy = { ...store }
  Reflect.deleteProperty(copy, "serve")
  Reflect.deleteProperty(copy, "images")
  return copy
}

function hasStoresConfig(options: BlobOptions | undefined): options is BlobStoresConfig {
  if (!options || !Object.hasOwn(options, "stores")) return false
  // SAFETY: The own-property check above establishes that this read cannot come from an inherited prototype.
  return isPlainObject((options as { stores?: unknown }).stores)
}

export function hasVercelBlobEnv(env: Record<string, string | undefined>): boolean {
  return Boolean(readEnv(env, "BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"))
}

function readRemote(value: unknown, path: string): boolean | undefined {
  if (value === undefined || value === true || value === false) return value
  throw blobErrorDiagnostics.BLOB_C0017({ message: `\`${path}\` must be true or false. Received ${JSON.stringify(value)}.` })
}

function applyDevelopmentMode(
  resolved: ResolvedBlobStoreConfig,
  options: { dev: boolean, env: Record<string, string | undefined>, inferred: boolean, path: string, remote: boolean | undefined, store?: string },
): ResolvedBlobStoreConfig {
  const { remote: _remote, ...local } = resolved
  if (local.driver === "fs") {
    if (options.remote && (options.dev || !options.inferred)) {
      throw blobErrorDiagnostics.BLOB_C0018({ message: `\`${options.path}\` is true, but the store uses the local \`fs\` driver. Set a hosted \`driver\`, or remove \`remote\`.` })
    }
    return local
  }
  if (!options.dev) return local
  if (options.remote) return { ...local, remote: true }
  if (local.driver === "cloudflare") return { ...local, localFallback: resolveFsStore({}, options.env, options.store) }
  if (!options.inferred) return local
  if (local.driver === "vercel" || local.driver === "s3") return resolveFsStore({}, options.env)
  return local
}

export function normalizeBlobOptions(
  options: BlobOptions | undefined,
  input: BlobResolutionInput = {},
): ResolvedBlobModuleOptions | undefined {
  if (options === false) {
    return
  }

  if (typeof options !== "undefined" && !isPlainObject(options)) {
    throw blobErrorDiagnostics.BLOB_C0007({ message: "`blob` must be a plain object." })
  }

  const env = input.env || process.env
  const dev = input.dev === true
  const hosting = normalizeHosting(input.hosting)
  const explicit = options as BlobStoreConfig | undefined
  const optionRecord = options as { serve?: false | BlobServeOptions } | undefined
  // SAFETY: `options` was validated as a plain object above, so this assertion only narrows its optional `stores` property.
  const storesOption = (options as { stores?: unknown } | undefined)?.stores
  if (options !== undefined && Object.hasOwn(options, "stores") && storesOption !== undefined && !isPlainObject(storesOption)) {
    throw blobErrorDiagnostics.BLOB_C0013({ message: "`blob.stores` must be a plain object." })
  }
  const serve = normalizeServeOptions(optionRecord?.serve)
  const images = normalizeImagesOptions(options?.images)
  const { serve: _serve, images: _images, ...storeOptions } = options || {}

  if (hasStoresConfig(options)) {
    const extra = Object.keys(options).find(key => key !== "stores" && !moduleOptions.includes(key) && Reflect.get(options, key) !== undefined)
    if (extra !== undefined) throw blobErrorDiagnostics.BLOB_UNKNOWN_STORE_OPTION({ drivers: [], key: extra, path: "blob" })
    const resolvedStores = Object.fromEntries(
      Object.entries(options.stores).map(([name, store]) => {
        const path = `blob.stores.${name}.remote`
        const remote = readRemote(isPlainObject(store) ? store.remote : undefined, path)
        const resolved = resolveExplicitStore(store, env, servedRoute(serve, name), `blob.stores.${name}`, name)
        assertKnownBlobStoreKeys(store, store.driver, `blob.stores.${name}`)
        return [name, applyDevelopmentMode(resolved, { dev, env, inferred: false, path, remote, store: name })]
      }),
    )
    const defaultStore = resolvedStores.default
    if (!defaultStore) throw blobErrorDiagnostics.BLOB_C0008({ message: "`blob.stores.default` is required when using named Blob stores." })
    return createResolvedConfig(env, defaultStore, resolvedStores, serve, images)
  }

  const remote = readRemote(explicit?.remote, "blob.remote")
  const mode = { dev, env, inferred: !explicit?.driver || input.presetDriver === true, path: "blob.remote", remote }

  if (explicit?.driver) {
    const resolved = resolveExplicitStore(withoutModuleOptions(explicit), env, servedRoute(serve, "default"), "blob")
    assertKnownBlobStoreKeys(explicit, explicit.driver, "blob", moduleOptions)
    return createResolvedConfig(env, applyDevelopmentMode(resolved, mode), undefined, serve, images)
  }
  const inferred = (driver: BlobStoreConfig["driver"], resolveStore: () => ResolvedBlobStoreConfig) => {
    assertKnownBlobStoreKeys(storeOptions, undefined, "blob", [], inferredBlobStoreOptions[driver])
    return createResolvedConfig(env, applyDevelopmentMode(resolveStore(), mode), undefined, serve, images)
  }

  const s3 = resolveS3EnvStore(env)
  if (s3) {
    return inferred("s3", () => s3)
  }

  if (hosting.includes("cloudflare")) {
    return inferred("cloudflare", () => resolveCloudflareStore(storeOptions as Partial<CloudflareR2BlobStoreConfig>, env))
  }

  if (hosting.includes("netlify")) {
    return inferred("netlify-blobs", () => resolveNetlifyStore({ name: (storeOptions as Partial<NetlifyBlobsStoreConfig>).name }))
  }

  if (hasVercelBlobEnv(env) || hosting.includes("vercel")) {
    return inferred("vercel", () => resolveVercelStore({}, env, servedRoute(serve, "default")))
  }

  return inferred("fs", () => resolveFsStore({}, env))
}

/**
 * The stores that a build reads while a framework prerenders in plain Node: a filesystem store as the app set it, and
 * the local folder in place of a hosted store. A build never calls a hosted store.
 */
export function prerenderBlobOptions(config: ResolvedBlobModuleOptions, env: Record<string, string | undefined> = process.env): ResolvedBlobModuleOptions {
  const local = (store: ResolvedBlobStoreConfig, name?: string) => store.driver === "fs" ? store : resolveFsStore({}, env, name)
  const stores = config.stores && Object.fromEntries(Object.entries(config.stores).map(([name, store]) => [name, local(store, name)]))
  if (stores) assertSeparateStoreLocations(stores, env, MASKED_BLOB_RUNTIME_VALUE)
  return { ...config, store: local(config.store), ...(stores ? { stores } : {}) }
}

export function warnVercelBlobFallback(
  target: { logger?: { error?: (message: string) => void } },
  config: ResolvedBlobModuleOptions | undefined,
  hosting?: string,
): void {
  if (!config || !normalizeHosting(hosting).includes("vercel")) return
  const stores = Object.values(config.stores || { default: config.store })
  if (!stores.some(store => store.driver === "fs")) return
  target.logger?.error?.("Vercel hosting requires Vercel Blob-backed storage. Connect a Blob store to the project (`BLOB_STORE_ID`) or set `BLOB_READ_WRITE_TOKEN`.")
}

export function isMaskedBlobRuntimeValue(value: string | undefined): boolean {
  return !value || value === MASKED_BLOB_RUNTIME_VALUE
}

/**
 * Resolves Vercel Blob credentials at runtime, in the order that Vercel documents:
 * a configured token, then OIDC with `BLOB_STORE_ID`, then `BLOB_READ_WRITE_TOKEN`.
 * For OIDC the store has no token, so `@vercel/blob` reads the OIDC token itself and
 * falls back to `BLOB_READ_WRITE_TOKEN` when no OIDC token exists, for example off Vercel.
 */
export function resolveRuntimeVercelBlobStore(
  config: ResolvedVercelBlobStoreConfig,
  env: Record<string, string | undefined>,
): ResolvedVercelBlobStoreConfig {
  const { token: configuredToken, tokenFromConfig, ...store } = config
  if (!isMaskedBlobRuntimeValue(configuredToken)) return config
  if (!tokenFromConfig && readEnv(env, "BLOB_STORE_ID")) return store

  const token = readEnv(env, "BLOB_READ_WRITE_TOKEN")
  if (!token) {
    if (tokenFromConfig) {
      throw blobErrorDiagnostics.BLOB_C0009({ message: "Missing runtime environment variable `BLOB_READ_WRITE_TOKEN` for the configured Vercel Blob token." })
    }
    throw blobErrorDiagnostics.BLOB_C0009({ message: "Missing Vercel Blob credentials. Connect a Blob store to the Vercel project so it gets `BLOB_STORE_ID`, or set `BLOB_READ_WRITE_TOKEN` off Vercel." })
  }
  return { ...store, token }
}

export function resolveRuntimeMinioBlobStore(
  config: ResolvedMinioBlobStoreConfig,
  env: Record<string, string | undefined>,
): ResolvedMinioBlobStoreConfig {
  const accessKeyId = isMaskedBlobRuntimeValue(config.accessKeyId)
    ? readEnv(env, ...MINIO_ACCESS_KEY_ENV) || config.accessKeyId
    : config.accessKeyId
  const secretAccessKey = isMaskedBlobRuntimeValue(config.secretAccessKey)
    ? readEnv(env, ...MINIO_SECRET_KEY_ENV) || config.secretAccessKey
    : config.secretAccessKey

  if (isMaskedBlobRuntimeValue(accessKeyId)) {
    throw blobErrorDiagnostics.BLOB_C0010({ message: "Missing runtime environment variable `MINIO_ACCESS_KEY_ID`, `MINIO_ACCESS_KEY`, `MINIO_ROOT_USER`, or `AWS_ACCESS_KEY_ID` for MinIO Blob." })
  }

  if (isMaskedBlobRuntimeValue(secretAccessKey)) {
    throw blobErrorDiagnostics.BLOB_C0011({ message: "Missing runtime environment variable `MINIO_SECRET_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_ROOT_PASSWORD`, or `AWS_SECRET_ACCESS_KEY` for MinIO Blob." })
  }

  return {
    ...config,
    accessKeyId,
    secretAccessKey,
  }
}
