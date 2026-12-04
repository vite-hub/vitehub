/*
 * Compares storage locations that config resolution can identify. Comparison keys are local to validation;
 * only display labels leave this module. This check does not query providers or resolve deployment-only values.
 */
import { resolve } from "pathe"

import { readEnv, trimmed } from "@vite-hub/internal/env"
import { isPlainObject } from "@vite-hub/internal/object"

import { blobErrorDiagnostics } from "./error-diagnostics.ts"
import type { ResolvedBlobStoreConfig } from "./types.ts"

type Env = Record<string, string | undefined>

interface Location {
  folder?: string
  key: string
  label: string
}

function location(label: string, ...parts: Array<string | boolean | undefined>): Location {
  return { key: JSON.stringify(parts), label }
}

function fsLocation(base: string): Location {
  const folder = resolve(base)
  return { ...location(`the folder ${folder}`, "fs", folder), folder }
}

function endpointLocation(endpoint: string | undefined, ignoreQuery = false) {
  if (!endpoint || !URL.canParse(endpoint)) return { key: endpoint }
  const url = new URL(endpoint)
  const address = `${url.origin}${url.pathname.replace(/\/+$/, "")}`
  return { address: url.username || url.password || url.search ? undefined : address, key: ignoreQuery ? address : address + url.search }
}

function netlifySiteID(encoded: string | undefined): string | undefined {
  if (!encoded) return
  try {
    const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))
    const context: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, byte => byte.charCodeAt(0))))
    return isPlainObject(context) && typeof context.siteID === "string" ? context.siteID : undefined
  }
  catch {
    return undefined
  }
}

function storeLocations(store: ResolvedBlobStoreConfig, env: Env, mask: string): Location[] {
  function value(option: string, configured: string | undefined, ...defaults: string[]) {
    const name = store.secretEnv?.[option]
    if (name) return readEnv(env, name)
    return configured && configured !== mask ? trimmed(configured) : readEnv(env, ...defaults)
  }

  switch (store.driver) {
    case "fs":
      return [fsLocation(store.base)]
    case "cloudflare": {
      const { binding, bucketName, jurisdiction, localFallback, remote } = store
      const account = value("accountId", store.accountId, "R2_ACCOUNT_ID", "CLOUDFLARE_R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID")
      const region = jurisdiction ? ` in the ${jurisdiction} jurisdiction` : ""
      return [
        ...(!remote ? [location(`the R2 binding \`${binding}\``, "r2-binding", binding)] : []),
        ...(!remote && bucketName ? [location(`the R2 bucket \`${bucketName}\`${region}`, "r2-bound-bucket", jurisdiction, bucketName)] : []),
        ...(bucketName ? [location(`the R2 bucket \`${bucketName}\`${region}`, "r2-bucket", account?.toLowerCase(), jurisdiction, bucketName)] : []),
        ...(localFallback ? [fsLocation(localFallback.base)] : []),
      ]
    }
    case "s3":
    case "minio": {
      const endpoint = value("endpoint", store.endpoint) ?? (env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS === "true" ? undefined : readEnv(env, "AWS_ENDPOINT_URL_S3", "AWS_ENDPOINT_URL"))
      const { address, key } = endpointLocation(endpoint)
      const label = address ? `the bucket \`${store.bucket}\` at ${address}` : `the S3 bucket \`${store.bucket}\``
      return [location(label, "s3", store.bucket, key)]
    }
    case "gcs":
      return [location(`the GCS bucket \`${store.bucket}\``, "gcs", store.bucket)]
    case "azure": {
      const label = `the Azure container \`${store.container}\``
      const endpoint = value("endpoint", store.endpoint)
      const account = store.accountName ?? readEnv(env, "AZURE_STORAGE_ACCOUNT_NAME", "AZURE_STORAGE_ACCOUNT")
      const connection = store.secretEnv?.connectionString
      if (!endpoint && connection) return [location(`${label} of the account in \`${connection}\``, "azure-connection", store.container, connection)]
      const { address, key } = endpointLocation(endpoint ?? (account ? `https://${account}.blob.core.windows.net` : undefined), true)
      const service = endpoint && address ? ` of the service at ${address}` : account ? ` of the account \`${account}\`` : ""
      return [location(label + service, "azure", store.container, key)]
    }
    case "netlify-blobs": {
      const site = store.siteID ?? netlifySiteID(env.NETLIFY_BLOBS_CONTEXT)
      const scope = store.deployScoped ? " of the deploy" : ""
      const label = `the Netlify Blobs store \`${store.name}\`${site ? ` of the site \`${site}\`` : ""}${scope}`
      return [location(label, "netlify-blobs", site, store.name, Boolean(store.deployScoped))]
    }
    case "vercel": {
      const tokenEnv = store.secretEnv?.token ?? (store.tokenFromConfig ? "BLOB_READ_WRITE_TOKEN" : undefined)
      const projectStore = tokenEnv ? undefined : readEnv(env, "BLOB_STORE_ID")?.replace(/^store_/, "")
      const token = value("token", store.token, "BLOB_READ_WRITE_TOKEN")
      const id = projectStore || /^vercel_blob_rw_([^_]+)_/.exec(token ?? "")?.[1]
      if (id) return [location("the Vercel Blob store", "vercel-id", id)]
      const label = `the Vercel Blob store of ${tokenEnv ? `\`${tokenEnv}\`` : "the project"}`
      return [location(label, "vercel-source", tokenEnv ?? (token ? "BLOB_READ_WRITE_TOKEN" : undefined))]
    }
  }
}

function containsFolder(parent: string, child: string): boolean {
  return child.startsWith(parent.endsWith("/") ? parent : `${parent}/`)
}

function sharedLocation(left: Location, right: Location): string | undefined {
  if (left.key === right.key) return left.label
  if (!left.folder || !right.folder) return
  if (containsFolder(left.folder, right.folder)) return right.label
  if (containsFolder(right.folder, left.folder)) return left.label
}

export function assertSeparateStoreLocations(stores: Record<string, ResolvedBlobStoreConfig>, env: Env, mask: string): void {
  const seen: Array<{ locations: Location[], name: string }> = []
  for (const [name, store] of Object.entries(stores)) {
    const locations = storeLocations(store, env, mask)
    for (const other of seen) {
      for (const left of other.locations) {
        for (const right of locations) {
          const shared = sharedLocation(left, right)
          if (shared) throw blobErrorDiagnostics.BLOB_STORES_SHARE_LOCATION({ left: other.name, location: shared, right: name })
        }
      }
    }
    seen.push({ locations, name })
  }
}
