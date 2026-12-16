---
title: Call providers without stored keys
description: Reach AWS, Google Cloud, Anthropic, and OpenAI from Cloudflare Workers and Vercel with the identity of the app, and set up previews.
navigation.title: Keyless provider access
navigation.order: 13
navigation.group: Architecture
icon: i-lucide-key-round
---

Cloudflare and Vercel give a deployed app an identity, as a short-lived OIDC token. AWS, Google Cloud, Anthropic, and OpenAI can trust that identity, so the app needs no access key that can leak or that you must rotate. You set up the trust once at the provider. Then you name the identity in ViteHub.

## Choose the option

| You call | On Cloudflare Workers | On Vercel | Setup |
| --- | --- | --- | --- |
| Files in S3 | Blob store with `driver: 's3'` and `binding` | Blob store with `driver: 's3'`, `region`, and `roleArn` | [Blob](/docs/blob/configure#s3-and-gcs-without-a-stored-key) |
| Files in Google Cloud Storage | Blob store with `driver: 'gcs'` and `binding` | Blob store with `driver: 'gcs'` and `workloadIdentityProvider` | [Blob](/docs/blob/configure#s3-and-gcs-without-a-stored-key) |
| Another AWS API | `aws({ origins, binding })` | `aws({ origins, region, roleArn })` | [Connections](/docs/connections/aws-google-cloud) |
| Another Google Cloud API | `googleCloud({ origins, binding })` | `googleCloud({ origins, workloadIdentityProvider })` | [Connections](/docs/connections/aws-google-cloud) |
| Anthropic or OpenAI models with the AI SDK | `anthropic({ binding })`, `openai({ binding })` | `anthropic({ federation })`, `openai({ federation })` | [Binding](/docs/gateways/configure#cloudflare-federated-credentials), [federation](/docs/gateways/configure#workload-identity-federation) |
| Models through Vercel AI Gateway | Not available: the gateway trusts only Vercel's own token | `vercel()` without `AI_GATEWAY_API_KEY` | [Gateways](/docs/gateways/configure) |
| Claude Code or Codex Drivers | `federation` with `identityToken` | `federation` | [Federation](/docs/gateways/configure#workload-identity-federation) |

None of these options falls back to a stored key. When the identity is missing or the provider refuses it, the call fails.

## Set up Cloudflare

1. Deploy the Worker once. Cloudflare assigns its [Worker ID](https://developers.cloudflare.com/workers/runtime-apis/bindings/federated-credentials/) on the first deploy, and a rename keeps it.
2. At the provider, trust the issuer `https://oidc.cloudflare.com/accounts/<ACCOUNT_ID>/federated` and the exact subject `worker:<WORKER_ID>`. For AWS, the audience is `sts.amazonaws.com`.
3. Add a `federated_credentials` entry for each identity to your Wrangler config. ViteHub does not write it.
4. Pass its `binding` name to the option in the table, and deploy.

The `identityToken` of a Driver comes from an `oidc_tokens` binding instead, and its issuer has no `/federated` suffix.

## Set up Vercel

1. Turn on [OIDC Federation](https://vercel.com/docs/oidc) for the project.
2. At the provider, trust the issuer `https://oidc.vercel.com/<team>` (the recommended Team issuer mode), the audience `https://vercel.com/<team>`, and the subject `owner:<team>:project:<project>:environment:production`.
3. Pass the role or the provider IDs to the option in the table, and deploy. These names are not secrets.

## Give previews their own identity

A trust rule for production refuses a preview, because the subject is different. Use a separate role, service account, or federation rule with access to test data only.

**Cloudflare.** The subject of a Preview is `worker:<WORKER_ID>:preview:<PREVIEW_ID>`. A Preview does not inherit the production bindings, so declare each one again under `previews`, with the same name:

```jsonc [wrangler.jsonc]
{
  "federated_credentials": [
    { "binding": "ORDERS_AWS", "provider": "aws", "role_arn": "arn:aws:iam::123456789012:role/orders", "region": "eu-west-1" }
  ],
  "previews": {
    "federated_credentials": [
      { "binding": "ORDERS_AWS", "provider": "aws", "role_arn": "arn:aws:iam::123456789012:role/orders-staging", "region": "eu-west-1" }
    ]
  }
}
```

`vitehub deploy --preview` then runs `wrangler preview`. When a `federated_credentials` or `oidc_tokens` binding is missing under `previews`, it stops with `SETUP_DEPLOY_PREVIEW_OIDC_BINDINGS` and deploys nothing.

Deploy passes `--ignore-base-config` to `wrangler preview`, so secrets and bindings from the Previews Base configuration in the Cloudflare dashboard do not reach a new Preview. Put the secrets that the Preview needs in `.env.preview`, and keep that file out of Git. See [Check Env before a deploy](/docs/cli/project#check-env-before-a-deploy). A Preview that already exists keeps what it started with.

**Vercel.** The subject of a preview deployment ends in `environment:preview`. Trust it in a separate role, and pass that role in the preview environment.

## Develop locally

| Host | What fails | What to do |
| --- | --- | --- |
| Cloudflare | The bindings have no local version, and `wrangler dev --remote` rejects them. Calls fail with `BLOB_FEDERATED_BINDING_MISSING`, `CONNECTIONS_FEDERATED_BINDING_MISSING`, or `GATEWAYS_BINDING_MISSING`. | Test in a Preview. In local development, use a local Blob store, an `apiKey()` Connection, or a gateway with an API key. |
| Vercel | A local process has no OIDC token. Calls fail with `BLOB_OIDC_TOKEN_MISSING`, `CONNECTIONS_OIDC_TOKEN_MISSING`, or `GATEWAYS_FEDERATION_TOKEN_MISSING`. | Run `vercel env pull` to get `VERCEL_OIDC_TOKEN`, and pull again when it expires. Its subject ends in `environment:development`, so the provider must trust that too. |
