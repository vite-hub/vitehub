import { awsWebIdentityCredentials } from "@vite-hub/internal/runtime/oidc-exchange"
import { isRuntimeBlob } from "@vite-hub/runtime/internal/runtime-type"
import { AwsClient } from "aws4fetch"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { exchangeOptions, federatedProvider, workerBinding } from "./federated.ts"

import type { AwsCredentials, CredentialSource } from "@vite-hub/internal/runtime/oidc-exchange"
import type { FederatedProviderOptions } from "./federated.ts"
import type { ConnectionFederatedProvider } from "./types.ts"

export type AwsProviderOptions<TApis extends object = object> = FederatedProviderOptions<TApis> & ({
  /** Cloudflare: the name of a `federated_credentials` binding with `"provider": "aws"`. It holds the role and the region. */
  binding: string
  region?: never
  roleArn?: never
  service?: never
} | {
  /** Vercel: the IAM role that trusts the OIDC issuer of the Vercel team. */
  roleArn: string
  /** The AWS region to sign for. The role is also assumed there. */
  region: string
  /** The name to sign for when AWS does not use the one in the host, for example `bedrock` for `bedrock-runtime`. */
  service?: string
  binding?: never
})

/**
 * An AWS API that the app calls as an IAM role, without a stored key.
 *
 * On Cloudflare a `federated_credentials` binding signs each request. On Vercel the app exchanges its OIDC token
 * for a short session of `roleArn` and signs with Signature Version 4.
 */
export function aws<const TApis extends object = object>(options: AwsProviderOptions<TApis>): ConnectionFederatedProvider<TApis> {
  const { binding, region, roleArn, service } = options
  if (binding && !region && !roleArn && !service) return federatedProvider("aws", options, workerBinding(binding, "the trust policy of the AWS role"))
  if (binding || !region || !roleArn) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "aws" })
  let credentials: CredentialSource<AwsCredentials> | undefined
  return federatedProvider("aws", options, {
    identity: roleArn,
    revokeAt: `Remove this project from the trust policy of \`${roleArn}\` in AWS IAM.`,
    connect: async (request) => {
      credentials ??= awsWebIdentityCredentials({ ...exchangeOptions(request), region, roleArn })
      const { accessKeyId, secretAccessKey, sessionToken } = await credentials()
      const client = new AwsClient({ accessKeyId, region, secretAccessKey, service, sessionToken })
      return async (url, init) => {
        const body = isRuntimeBlob(init.body) ? await init.body.arrayBuffer() : init.body
        return await request(await client.sign(url, { ...init, body }))
      }
    },
  })
}
