---
title: AWS and Google Cloud
description: Call AWS and Google Cloud APIs from a Connection without a stored key, through a Cloudflare binding or the Vercel OIDC token.
navigation.order: 10
icon: i-lucide-key-round
---

`aws()` and `googleCloud()` define a Connection that the host signs in. There is no key to set and nothing to connect. On Cloudflare, a binding signs each request outside the Worker. On Vercel, ViteHub trades the OIDC token of the Function for a short-lived credential. Access rules, approvals, activity, and the request policy work as for other Connections.

To call Gmail or another API as a person who signs in, use [`google()`](/docs/connections/configure#provider-origins).

## On Cloudflare

Add a [`federated_credentials` binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/federated-credentials/) for each identity to your Wrangler config. ViteHub does not write it:

```jsonc [wrangler.jsonc]
{
  "federated_credentials": [
    { "binding": "ORDERS_AWS", "provider": "aws", "role_arn": "arn:aws:iam::123456789012:role/orders", "region": "eu-west-1" },
    { "binding": "ANALYTICS_GCP", "provider": "gcp", "workload_identity_provider": "projects/123456789012/locations/global/workloadIdentityPools/workers/providers/cloudflare" }
  ]
}
```

Then pass the binding name. The binding holds the role, the region, the service account, and the scopes, so the provider takes none of them:

```ts [server/connections/orders.ts]
import { defineConnection } from 'vite-hub/connections'
import { aws } from 'vite-hub/connections/aws'

export default defineConnection({
  provider: aws({ binding: 'ORDERS_AWS', origins: ['https://dynamodb.eu-west-1.amazonaws.com'] }),
  access: { server: { read: true, write: ['fetch'] } },
})
```

```ts [server/connections/analytics.ts]
import { defineConnection } from 'vite-hub/connections'
import { googleCloud } from 'vite-hub/connections/google-cloud'

export default defineConnection({
  provider: googleCloud({ binding: 'ANALYTICS_GCP', origins: ['https://bigquery.googleapis.com'] }),
  access: { server: { read: true } },
})
```

## On Vercel

Turn on [OIDC Federation](https://vercel.com/docs/oidc) for the project, and make the AWS role or the Google Workload Identity provider trust the issuer of your Vercel team. Then name the identity:

```ts [server/connections/orders.ts]
import { defineConnection } from 'vite-hub/connections'
import { aws } from 'vite-hub/connections/aws'

export default defineConnection({
  provider: aws({
    origins: ['https://dynamodb.eu-west-1.amazonaws.com'],
    region: 'eu-west-1',
    roleArn: 'arn:aws:iam::123456789012:role/orders',
  }),
  access: { server: { read: true, write: ['fetch'] } },
})
```

```ts [server/connections/analytics.ts]
import { defineConnection } from 'vite-hub/connections'
import { googleCloud } from 'vite-hub/connections/google-cloud'

export default defineConnection({
  provider: googleCloud({
    origins: ['https://bigquery.googleapis.com'],
    workloadIdentityProvider: 'projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel',
    serviceAccount: 'analytics@example.iam.gserviceaccount.com',
  }),
  access: { server: { read: true } },
})
```

A server process keeps one credential for each provider, shares it between requests, and renews it 5 minutes before it expires.

## Options

| Option | Provider | Description |
| --- | --- | --- |
| `origins` | Both | Required. Exact origins that get signed requests, with no wildcard. |
| `apis` | Both | Typed API catalogs. Requests to their root URLs are signed too. |
| `requests` | Both | Pacing, retries, and a timeout. See [Request policy](/docs/connections/configure#request-policy). |
| `binding` | Both | Cloudflare. Name of the `federated_credentials` binding. It replaces every option below. |
| `region` | `aws()` | Vercel. The region to sign for and to assume the role in. |
| `roleArn` | `aws()` | Vercel. The role to assume. |
| `service` | `aws()` | Vercel. The name to sign for. Default: the service name in the host. |
| `workloadIdentityProvider` | `googleCloud()` | Vercel. `projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. |
| `serviceAccount` | `googleCloud()` | Vercel. The service account to impersonate. Without it, Google sees the federated identity. |
| `scopes` | `googleCloud()` | Vercel. Default: `['https://www.googleapis.com/auth/cloud-platform']`. |

For `aws()` on Vercel, use the AWS host of the service, such as `https://sqs.eu-west-1.amazonaws.com`. ViteHub reads the name of the service to sign for from it, and a custom domain does not have one. ViteHub signs every request for `region`, so define one Connection for each region.

Some AWS services sign for another name than the one in their host, and answer `403` when it is wrong. Set `service` for them, in a Connection of their own: `service: 'bedrock'` for `bedrock-runtime.eu-west-1.amazonaws.com`, for example.

## Call the API

```ts [server/api/orders/[id].get.ts]
import { useConnection } from 'vite-hub/connections'
import { defineEventHandler, getRouterParam } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const [error, response] = await useConnection('orders').fetch('https://dynamodb.eu-west-1.amazonaws.com/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'DynamoDB_20120810.GetItem' },
    body: JSON.stringify({ TableName: 'orders', Key: { id: { S: getRouterParam(event, 'id') } } }),
  })
  if (error) throw error
  return await response.json()
})
```

Many AWS APIs use `POST` for reads too. ViteHub cannot see the difference, so a `POST` sent with `fetch` needs `write: ['fetch']` in the [access rule](/docs/connections/configure#access-rules). `write: true` and `write: 'approve'` do not cover it. Add `approve: true` to ask for an approval first. What the Connection can do at AWS or Google is up to the role or the service account, so give it only the permissions that the app needs.

- Each attempt is signed again, also after a retry.
- ViteHub removes `authorization`, `x-amz-date`, and `x-amz-security-token` headers that the caller passes.
- A request to an origin that is not listed fails with `CONNECTIONS_ORIGIN_NOT_ALLOWED`. After a redirect to another origin, ViteHub stops signing.

## Inspect and revoke

`inspect()`, `vitehub connections inspect`, and the Console show the Connection as `connected`, with the binding, the role, or the service account as its account. This means that it is defined. It does not check the binding or the trust at AWS or Google.

ViteHub holds no grant that it could delete, so `connect`, `set-key`, and `revoke` fail with `CONNECTIONS_INVALID_REQUEST`. To stop the access, remove the Worker or the Vercel project from the trust policy of the role or from the Workload Identity provider. The error of `revoke` names it.

Calls also run without a valid `VITEHUB_CONNECTIONS_KEY`, but then there is no activity log, and approvals do not work. The `connections` option of `vitehub()` still turns on the [Database](/docs/database), so a host without a default one, such as Vercel, needs its connection.

An approval belongs to the binding name, the role, or the service account that the Connection had when it was requested, and does not run after you change it in the definition.

When you move an `apiKey()` Connection to `aws()` or `googleCloud()`, run `vitehub connections revoke <name>` first. Afterwards ViteHub refuses the command, and the old key stays sealed in the Database.

## Errors

ViteHub never falls back to a stored key.

| Code | Cause |
| --- | --- |
| [`CONNECTIONS_FEDERATED_BINDING_MISSING`](/docs/connections/diagnostics/connections_federated_binding_missing) | The Worker env has no binding with this name. The binding has no local version, so `wrangler dev` cannot run the Connection. Test it in a Preview or a deployed Worker. |
| [`CONNECTIONS_OIDC_TOKEN_MISSING`](/docs/connections/diagnostics/connections_oidc_token_missing) | The process has no Vercel OIDC token. Run `vercel env pull` to get `VERCEL_OIDC_TOKEN` locally. |
| [`CONNECTIONS_OIDC_EXCHANGE_FAILED`](/docs/connections/diagnostics/connections_oidc_exchange_failed) | AWS or Google refused the token. The message names the host and the HTTP status, never the token or the response body. |
