import type { ResolvedBlobStoreConfig } from "../types.ts"

/** files-sdk backdates the start of the seven-day Azure delegation key by one minute. */
export const KEYLESS_AZURE_MAX_EXPIRES_IN = 7 * 24 * 60 * 60 - 60

/** The longest URL, in seconds, that temporary AWS credentials sign. They renew 5 minutes before the 1 hour session ends. */
export const KEYLESS_S3_MAX_EXPIRES_IN = 3300

/** An S3 or GCS store that reaches the bucket with an OIDC identity instead of a stored key. */
export function isKeylessStore(store: ResolvedBlobStoreConfig): boolean {
  if (store.driver === "s3") return Boolean(store.binding || store.roleArn)
  if (store.driver === "gcs") return Boolean(store.binding || store.workloadIdentityProvider)
  return false
}
