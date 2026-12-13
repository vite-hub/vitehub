import type { DeploymentEnvContext, DeploymentEnvEntry, DeploymentWriteTarget } from "@vite-hub/internal/build/deployment-plan-output"

import { isMaskedBlobRuntimeValue } from "./config.ts"

import type { BlobViteRuntimeConfig } from "./vite-config.ts"
import type { ResolvedBlobStoreConfig } from "./types.ts"

const owners = ["blob"]

function entry(names: readonly string[], required: boolean, secret = true): DeploymentEnvEntry {
  return { names, required, secret, hasDefault: false, owners }
}

export const r2CredentialNames = {
  accountId: ["R2_ACCOUNT_ID", "CLOUDFLARE_R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID"],
  accessKeyId: ["R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID"],
  secretAccessKey: ["R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_SECRET_ACCESS_KEY"],
} as const
export const minioCredentialNames = {
  accessKeyId: ["MINIO_ACCESS_KEY_ID", "MINIO_ACCESS_KEY", "MINIO_ROOT_USER", "AWS_ACCESS_KEY_ID"],
  secretAccessKey: ["MINIO_SECRET_ACCESS_KEY", "MINIO_SECRET_KEY", "MINIO_ROOT_PASSWORD", "AWS_SECRET_ACCESS_KEY"],
} as const

function storeEntries(store: ResolvedBlobStoreConfig, host: DeploymentEnvContext["host"]): DeploymentEnvEntry[] {
  const secretEnv = store.secretEnv ?? {}
  switch (store.driver) {
    case "vercel": {
      if (!isMaskedBlobRuntimeValue(store.token)) return []
      return [entry(store.tokenFromConfig ? ["BLOB_READ_WRITE_TOKEN"] : ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"], true)]
    }
    case "cloudflare": {
      const required = host !== "cloudflare"
      return [
        ...(!store.accountId || isMaskedBlobRuntimeValue(store.accountId) ? [entry(r2CredentialNames.accountId, required)] : []),
        ...(["accessKeyId", "secretAccessKey"] as const).map(option => entry(secretEnv[option] ? [secretEnv[option]] : r2CredentialNames[option], required)),
      ]
    }
    case "minio":
      return (["accessKeyId", "secretAccessKey"] as const).flatMap(option => secretEnv[option]
        ? [entry([secretEnv[option]], true)]
        : isMaskedBlobRuntimeValue(store[option]) ? [entry(minioCredentialNames[option], true)] : [])
    case "fs":
      return [entry(["VITEHUB_SECRET"], false)]
    default:
      return Object.values(secretEnv).map(name => entry([name], true))
  }
}

/**
 * The variables that the Blob stores read on the deployed host: the Vercel Blob credentials, the R2 HTTP or MinIO
 * credentials, `VITEHUB_SECRET` for the signed links of `fs` stores, and every credential that the config read from env.
 */
export function blobDeploymentEnv(config: BlobViteRuntimeConfig["blob"], context: DeploymentEnvContext): DeploymentEnvEntry[] {
  if (!config) return []
  return Object.values(config.stores ?? { default: config.store }).flatMap(store => storeEntries(store, context.host))
}

/** Netlify's site and deploy stores can both work without any configured credentials. */
export function blobDeploymentWriteTargets(config: BlobViteRuntimeConfig["blob"], context: DeploymentEnvContext): DeploymentWriteTarget[] {
  if (!config || context.host !== "netlify") return []
  return Object.entries(config.stores ?? { default: config.store }).flatMap(([name, store]): DeploymentWriteTarget[] => {
    if (store.driver !== "netlify-blobs") return []
    return [{
      resource: `blob:netlify:${name}`,
      status: store.deployScoped ? "separate" : "shared",
      reason: store.deployScoped ? "Netlify scopes this Blob store to the deploy." : "Netlify Blob stores are shared across deploys of the site by default.",
    }]
  })
}
