---
title: Azure
description: Call Azure APIs from a Connection without a client secret, with a Microsoft Entra app registration that trusts Cloudflare or Vercel.
navigation.order: 11
icon: i-lucide-key-round
---

`azure()` defines a Connection that calls an Azure API as a Microsoft Entra app registration. There is no client secret to set and nothing to connect. ViteHub trades the OIDC token of the Cloudflare Worker or the Vercel Function for an access token that lasts about an hour. Access rules, approvals, activity, and the request policy work as for other Connections.

For files in Azure Blob Storage, use a [Blob store](/docs/blob/configure#azure-without-a-stored-key).

## Trust the host in Microsoft Entra

Create an app registration, and add a federated credential of the type **Other issuer** to it. Give it the audience `api://AzureADTokenExchange` for Cloudflare, or `https://vercel.com/<team>` for Vercel:

| Host | Issuer | Subject |
| --- | --- | --- |
| Cloudflare | `https://oidc.cloudflare.com/accounts/<ACCOUNT_ID>` | `worker:<WORKER_ID>` |
| Vercel | `https://oidc.vercel.com/<team>` | `owner:<team>:project:<project>:environment:production` |

Then give the app registration only the Azure roles that the app needs. A new role can take some minutes to work.

## On Vercel

Turn on [OIDC Federation](https://vercel.com/docs/oidc) for the project, and name the app registration:

```ts [server/connections/vault.ts]
import { defineConnection } from 'vite-hub/connections'
import { azure } from 'vite-hub/connections/azure'

export default defineConnection({
  provider: azure({
    origins: ['https://my-vault.vault.azure.net'],
    tenantId: '00000000-0000-0000-0000-000000000000',
    clientId: '11111111-1111-1111-1111-111111111111',
    scope: 'https://vault.azure.net/.default',
  }),
  access: { server: { read: true } },
})
```

## On Cloudflare

Cloudflare has no `federated_credentials` provider for Azure. Add an [`oidc_tokens` binding](https://developers.cloudflare.com/workers/configuration/federated-credentials/oidc-tokens/) to your Wrangler config instead. Microsoft Entra needs `RS256`:

```jsonc [wrangler.jsonc]
{
  "oidc_tokens": [
    { "binding": "AZURE_TOKEN", "audience": "api://AzureADTokenExchange", "alg": "RS256" }
  ]
}
```

Then add `binding: 'AZURE_TOKEN'` to the options of `azure()`. The access token stays in the memory of the Worker, unlike with `aws()` and `googleCloud()`, where Cloudflare signs outside of it.

## Options

| Option | Description |
| --- | --- |
| `origins` | Required. Exact origins that get the access token, with no wildcard. |
| `tenantId` | Required. The tenant of the app registration. |
| `clientId` | Required. The application (client) ID of the app registration. |
| `scope` | Required. The Azure service to get a token for. |
| `binding` | Cloudflare. Name of the `oidc_tokens` binding. |
| `apis` | Typed API catalogs. Requests to their root URLs get the access token too. |
| `requests` | Pacing, retries, and a timeout. See [Request policy](/docs/connections/configure#request-policy). |

A token works for one Azure service, so define one Connection for each scope:

| Service | `scope` |
| --- | --- |
| Azure Resource Manager | `https://management.azure.com/.default` |
| Key Vault | `https://vault.azure.net/.default` |
| Storage | `https://storage.azure.com/.default` |

## Call the API

```ts [server/api/secrets.get.ts]
import { useConnection } from 'vite-hub/connections'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, response] = await useConnection('vault').fetch('https://my-vault.vault.azure.net/secrets?api-version=7.4')
  if (error) throw error
  return await response.json()
})
```

Azure needs a version in each request: `api-version` in the URL for most services, and the `x-ms-version` header for Storage.

ViteHub removes an `authorization` header that the caller passes. After a redirect to another origin, it stops sending the token.

## Inspect and revoke

`inspect()`, `vitehub connections inspect`, and the Console show the Connection as `connected`, with the client ID as its account. This does not check the trust in Microsoft Entra. `connect`, `set-key`, and `revoke` fail with `CONNECTIONS_INVALID_REQUEST`. To stop the access, remove the federated credential from the app registration.

## Errors

| Code | Cause |
| --- | --- |
| [`CONNECTIONS_FEDERATED_BINDING_MISSING`](/docs/connections/diagnostics/connections_federated_binding_missing) | The Worker env has no `oidc_tokens` binding with this name. The binding has no local version, so test it in a Preview or a deployed Worker. |
| [`CONNECTIONS_OIDC_TOKEN_MISSING`](/docs/connections/diagnostics/connections_oidc_token_missing) | The process has no Vercel OIDC token. Run `vercel env pull` to get `VERCEL_OIDC_TOKEN` locally. |
| [`CONNECTIONS_OIDC_EXCHANGE_FAILED`](/docs/connections/diagnostics/connections_oidc_exchange_failed) | Microsoft Entra refused the token, or Cloudflare issued none. Check the issuer, the subject, and the audience of the federated credential. |
