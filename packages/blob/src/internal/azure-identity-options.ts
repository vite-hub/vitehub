import { trimmed } from "@vite-hub/internal/env"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { KEYLESS_AZURE_MAX_EXPIRES_IN } from "./keyless-store.ts"

import type { AzureBlobStoreConfig } from "../types.ts"

export function assertAzureIdentityOptions(store: AzureBlobStoreConfig, path: string): void {
  const invalid = (message: string) => blobErrorDiagnostics.BLOB_KEYLESS_OPTIONS_INVALID({ message: `\`${path}\` ${message}` })
  const blank = (["clientId", "tenantId"] as const).find(option => store[option] !== undefined && !trimmed(store[option]))
  if (blank) throw invalid(`requires a non-empty \`${blank}\`.`)
  if (store.managedIdentity && store.tenantId) throw invalid("sets both `managedIdentity` and `tenantId`. Use `managedIdentity` on an Azure host and `tenantId` with `clientId` on Vercel.")
  if (store.tenantId && !store.clientId) throw invalid("sets `tenantId` without `clientId`. Set the client ID of the app registration.")
  if (store.clientId && !store.tenantId && !store.managedIdentity) throw invalid("sets `clientId` without `managedIdentity` or `tenantId`.")
  if (!store.managedIdentity && !store.tenantId) return
  if ((store.defaultUrlExpiresIn ?? 0) > KEYLESS_AZURE_MAX_EXPIRES_IN) {
    throw invalid(`sets \`defaultUrlExpiresIn\` above ${KEYLESS_AZURE_MAX_EXPIRES_IN} seconds for an Azure identity.`)
  }
  const conflict = (["accountKey", "connectionString", "sasToken"] as const).find(option => store[option] !== undefined)
  if (conflict) throw invalid(`sets \`${conflict}\` with \`${store.managedIdentity ? "managedIdentity" : "tenantId"}\`. A store with an identity never uses a stored key.`)
}
