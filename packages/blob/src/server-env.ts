import type { PackageServerEnvField, PackageServerEnvFields } from "@vite-hub/internal/build/vite"

import { isMaskedBlobRuntimeValue } from "./config.ts"
import { minioCredentialNames, r2CredentialNames } from "./deployment-env.ts"

import type { BlobViteRuntimeConfig } from "./vite-config.ts"
import type { ResolvedBlobStoreConfig } from "./types.ts"

const credentialDescriptions = {
  accessKeyId: "The access key ID",
  secretAccessKey: "The secret access key",
} as const

function storeFields(name: string, store: ResolvedBlobStoreConfig, host: string | undefined): Record<string, PackageServerEnvField> {
  const label = name === "default" ? "the default Blob store" : `the ${name} Blob store`
  const secretEnv = store.secretEnv ?? {}
  switch (store.driver) {
    case "vercel":
      if (!isMaskedBlobRuntimeValue(store.token)) return {}
      return { token: { names: store.tokenFromConfig ? ["BLOB_READ_WRITE_TOKEN"] : ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"], secret: true, description: `The Vercel Blob credential of ${label}.` } }
    case "cloudflare": {
      // On Cloudflare, the binding holds the store and the driver reads the HTTP credentials only for signed URLs.
      const use = host === "cloudflare" ? "signs the URLs of" : "connects to"
      return {
        ...(!store.accountId || isMaskedBlobRuntimeValue(store.accountId) ? { accountId: { names: r2CredentialNames.accountId, secret: true, description: `The Cloudflare account that owns the R2 bucket of ${label}.` } } : {}),
        ...Object.fromEntries((["accessKeyId", "secretAccessKey"] as const).map(option => [option, {
          names: secretEnv[option] ? [secretEnv[option]] : r2CredentialNames[option],
          secret: true,
          description: `${credentialDescriptions[option]} that ${use} ${label}.`,
        }])),
      }
    }
    case "minio":
      return Object.fromEntries((["accessKeyId", "secretAccessKey"] as const).flatMap((option) => {
        const names = secretEnv[option] ? [secretEnv[option]] : isMaskedBlobRuntimeValue(store[option]) ? minioCredentialNames[option] : []
        return names.length ? [[option, { names, secret: true, description: `${credentialDescriptions[option]} that connects to ${label}.` }]] : []
      }))
    case "fs":
      // `VITEHUB_SECRET` belongs to ViteHub, not to Blob.
      return {}
    default:
      return Object.fromEntries(Object.entries(secretEnv).map(([option, envName]) => [option, { names: [envName], secret: true, description: `The ${option} credential of ${label}.` }]))
  }
}

/** The Server Env fields of the Blob stores, by store name, so Setup pages show them. The same variables as `blobDeploymentEnv()`. */
export function blobServerEnv(config: BlobViteRuntimeConfig["blob"], host: string | undefined): PackageServerEnvFields {
  if (!config) return {}
  const fields: PackageServerEnvFields = {}
  for (const [name, store] of Object.entries(config.stores ?? { default: config.store })) {
    const group = storeFields(name, store, host)
    if (Object.keys(group).length) fields[name] = group
  }
  return fields
}
