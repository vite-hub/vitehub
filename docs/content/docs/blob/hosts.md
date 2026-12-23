---
title: Blob hosts
description: Set up host output, development access, Cloudflare R2, AWS S3, S3-compatible storage, and MinIO.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Host output

Nitro writes the host output. `vitehub({ blob })` adds a Nitro plugin that picks the store and loads its driver. On a Cloudflare host, it also adds the R2 bucket bindings to the generated `wrangler.json`. Put bucket names, tokens, and bindings in integration config or deployment setup. Your code keeps importing `blob` from `vite-hub/blob` when you switch providers.

## What each host can do

Read `blob.capabilities` before a call that a host may not support. A call that needs a `No` returns `BLOB_OPERATION_UNSUPPORTED` with the reason in `error.data.reason`. It does not throw. `nativeRange` describes how the driver reads a range, not whether it can read one.

| Capability | fs | Cloudflare | Vercel | Netlify | S3 | MinIO | GCS | Azure |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `cacheControl` | Yes | Yes | No. No cache header on the object. | No. No cache header on the object. | Yes | Yes | Yes | Yes |
| `createOnly` | Yes | Yes | Yes | Yes | Yes | No. No conditional write. | No. No conditional write. | No. No conditional write. |
| `ifMatch` | Yes | Yes | Yes | Yes | Yes | No. No conditional write. | No. No conditional write. | No. No conditional write. |
| `metadata` | Yes | Yes | No. No custom metadata. | Yes | Yes | Yes | Yes | Yes |
| `multipart` | Yes | Yes | Yes | No. Upload with one `put()`. | Yes | Yes | No. A resumable upload takes chunks in order. | Yes |
| `nativeRange` | No. Reads the object and slices locally. | Yes | No. Reads the object and slices locally. | No. Reads the object and slices locally. | Yes | Yes | Yes | Yes |
| `signContentLength` | Yes | Yes | No. Bind the largest size with `maxSize`. | No. No signed URL. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. |
| `signCreateOnly` | No. The app does not check that the object is new. | Yes | Yes | No. No signed URL. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. |
| `signGet` | Yes | Yes | No. Use `blob.serve()`. | No. Use `blob.serve()`. | Yes | Yes | Yes | Yes |
| `signMaxSize` | Yes | No. Bind the exact size with `contentLength`. | Yes | No. No signed URL. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. | No. A plain `PUT` URL cannot bind it. |
| `signPut` | Yes | Yes | Yes | No. Use `handleUpload()`. | Yes | Yes | Yes | Yes |

This matrix shows each driver's baseline capabilities. A store adjusts its own `blob.capabilities`: signing turns off for an R2 binding without S3 credentials, a Vercel store without `BLOB_READ_WRITE_TOKEN`, and an Azure store with only a SAS token. Cloudflare's local dev fallback reports `fs` flags. When Azure or GCS discovers at runtime that it has no signer, the store disables `signGet` and `signPut` and `sign()` returns `BLOB_OPERATION_UNSUPPORTED`.

On S3, MinIO, GCS, Azure, and R2 over HTTP, `put()` stores and returns `cacheControl`, while `head()`, `list()`, and `copy()` omit it because the provider SDK does not read it back.

The Cloudflare column covers R2 bindings. Without a binding, Cloudflare uses the R2 HTTP API (`accountId`, `accessKeyId`, `secretAccessKey`, `bucketName`), where `createOnly`, `ifMatch`, and `nativeRange` are `No` and `multipart` is `Yes`. `S3` refers to AWS; custom S3-compatible `endpoint` stores have no conditional writes (`createOnly` and `ifMatch` are `No`). Run `vitehub inspect capabilities blob` to inspect your store's flags and reasons.

Two reads work on every host: [`blob.stream(pathname, { range })`](/docs/blob/server-api#stream-a-range-and-read-a-public-url) reads only the requested bytes when `nativeRange` is `true`, and slices locally when `false`. [`blob.url(pathname)`](/docs/blob/server-api#stream-a-range-and-read-a-public-url) returns the public URL or `null`; `fs`, Netlify, an R2 binding, and a private Vercel store have none, so they return the served URL when `blob.serve` is enabled, or use `blob.sign()`.

## Read and write blobs during development

`vite dev` uses a local store unless the store sets `remote: true`, or an explicit `driver` other than `cloudflare`. Read [Use the real store in development](/docs/blob/configure#use-the-real-store-in-development).

`vitehub({ blob })` adds the `vitehub blob` CLI commands (`list`, `head`, `put`, `get`, `delete`, `media`, and `variants`), which run the same `blob.*` Console RPC operations as the Console Blob page. `put` sends the file as base64 JSON, so `put` and `get` handle files up to 8 MiB, and the commands do not print blob URLs. Read [CLI](/docs/cli/primitives#read-and-write-blobs) for every command and option.

## Cloudflare R2 bucket

An R2 store uses its runtime binding when available (`binding` defaults to `BLOB`). Setting `bucketName` adds the R2 binding to generated `wrangler.json`. Unknown driver options fail with `BLOB_UNKNOWN_STORE_OPTION`. Without `driver`, every store accepts `remote`, inferred Cloudflare stores accept `binding`, `bucketName`, and `jurisdiction`, and inferred Netlify stores accept `name`. If `S3_*` vars select S3 instead of the host driver, set `driver` explicitly to pass Cloudflare or Netlify options.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      driver: 'cloudflare',
      binding: 'BLOB',
      bucketName: 'assets',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      blob: {
        driver: 'cloudflare',
        binding: 'BLOB',
        bucketName: 'assets',
      },
    }),
  ],
})
```
:::
::

### Jurisdictional buckets

Add `jurisdiction: 'eu'` (or `'fedramp'` or `'us'`) to the Cloudflare `blob` config above when the bucket uses a [Cloudflare R2 jurisdiction](https://developers.cloudflare.com/r2/reference/data-location/#jurisdictional-restrictions).

ViteHub uses it in three places:

- The `r2_buckets` entry, so the Worker binding opens the right bucket.
- `vitehub provision run` sends the `cf-r2-jurisdiction` header when it lists and creates buckets. Without it, Cloudflare hides the bucket, and provisioning creates a second bucket with the same name in the default jurisdiction.
- HTTP fallback and `blob.sign()` use the jurisdiction S3 API host, `https://<account-id>.<jurisdiction>.r2.cloudflarestorage.com`.

You cannot change a bucket's jurisdiction after Cloudflare creates it. If your `wrangler` config has an `r2_buckets` entry with the same `binding` and another `jurisdiction`, the build fails. Set `jurisdiction` in the Blob config and remove that entry.

Without a runtime binding, ViteHub uses R2 over HTTP through its bundled Files SDK adapter. Set `accessKeyId` and `secretAccessKey` in runtime env, not app config. Values that are not secret, such as `bucketName`, can stay in config.

```env [.env]
R2_ACCOUNT_ID=account-id
R2_ACCESS_KEY_ID=access-key-id
R2_SECRET_ACCESS_KEY=secret-access-key
R2_BUCKET_NAME=assets
```

| Runtime value | Source |
| --- | --- |
| `accountId` | `R2_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCOUNT_ID`, `CLOUDFLARE_ACCOUNT_ID` |
| `accessKeyId` | `R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID` |
| `secretAccessKey` | `R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY` |
| `bucketName` | `bucketName` config, or `BLOB_BUCKET_NAME`, `CLOUDFLARE_R2_BUCKET_NAME`, `R2_BUCKET_NAME` read at build time for the generated `r2_buckets`. HTTP fallback can also read them from runtime env. |
| `jurisdiction` | `jurisdiction` config, or `R2_JURISDICTION`, `CLOUDFLARE_R2_JURISDICTION` read at build time. Runtime env does not change it. |

For HTTP fallback, install the same `@aws-sdk/*` packages listed under [S3-compatible object storage](#s3-compatible-object-storage).

## S3-compatible object storage

Use `driver: 's3'` for AWS S3 and for S3-compatible providers that have no driver of their own in ViteHub. Install the AWS SDK peer packages unless you use a Cloudflare `binding` or a Vercel `roleArn`. AWS IAM roles still need these packages.

```bash pm [commands/install-s3]
pnpm add @aws-sdk/client-s3 @aws-sdk/lib-storage @aws-sdk/s3-presigned-post @aws-sdk/s3-request-presigner
```

### Same route, different store config

Keep the same route when you switch stores. This example writes a text file. Use a test bucket and protect the route before you deploy it.

```ts [server/api/files.post.ts]
import { defineEventHandler, HTTPError, readRawBody } from 'vite-hub/server'
import { blob } from 'vite-hub/blob'

export default defineEventHandler(async (event) => {
  const text = await readRawBody(event)
  if (!text) {
    throw new HTTPError({ status: 400, message: 'Send a text body.' })
  }

  const [error, object] = await blob.put('hello.txt', text, { contentType: 'text/plain' })
  if (error) throw error
  return { pathname: object.pathname, size: object.size }
})
```

#### AWS S3

Create the bucket first. Set `bucket` and `region`, and leave `endpoint` and `forcePathStyle` out. The AWS SDK can read `region` from `AWS_REGION` or `AWS_DEFAULT_REGION` at runtime. Stores with a `binding` or `roleArn` require an explicit `region`. Add `publicBaseUrl` only when a CDN or custom domain serves the bucket.

Grant only the IAM actions your app uses. For basic reads, writes, and deletes, grant `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` on the objects the app uses. To list objects, grant `s3:ListBucket` on the bucket. Without `s3:ListBucket`, S3 returns `403` instead of `404` when you request a missing object.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      driver: 's3',
      bucket: 'app-assets',
      region: 'eu-west-1',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      blob: {
        driver: 's3',
        bucket: 'app-assets',
        region: 'eu-west-1',
      },
    }),
  ],
})
```
:::
::

Conditional writes (`overwrite: false` and `ifMatch`) work with `driver: 's3'` only on AWS S3, where `endpoint` is unset or points to an `amazonaws.com` or `amazonaws.com.cn` host.

#### S3-compatible endpoint (local MinIO)

To test your AWS configuration locally, create the `vitehub-blob` bucket in MinIO. Keep `driver: 's3'` and set `endpoint`, `region`, and `forcePathStyle: true`. For an app that uses MinIO directly, use `driver: 'minio'`. Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the runtime environment to match your MinIO user and password.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      driver: 's3',
      bucket: 'vitehub-blob',
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      forcePathStyle: true,
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      blob: {
        driver: 's3',
        bucket: 'vitehub-blob',
        endpoint: 'http://localhost:9000',
        region: 'us-east-1',
        forcePathStyle: true,
      },
    }),
  ],
})
```
:::
::

For a third-party S3-compatible endpoint, ViteHub sets `blob.capabilities.createOnly` and `blob.capabilities.ifMatch` to `false`, and conditional `put()` calls return `BLOB_OPERATION_UNSUPPORTED`.

#### When to pick native R2 or MinIO instead

| Target | Recommended config | Why |
| --- | --- | --- |
| AWS S3 | `driver: 's3'` without `endpoint` | Supports conditional writes. Use the AWS SDK credential chain, a Cloudflare binding, or a Vercel OIDC role. |
| Other S3-compatible services | `driver: 's3'` with `endpoint` (and `forcePathStyle: true` if required) | Use the same S3 client across services. ViteHub disables conditional writes. |
| Cloudflare R2 | `driver: 'cloudflare'` | The Worker binding supports conditional writes without S3 keys. Development stays local unless you set `remote: true`. |
| Local or Docker Compose MinIO | `driver: 'minio'` | Uses MinIO environment variables and path-style requests by default. See [MinIO object storage](#minio-object-storage). |

### S3 credentials and development access

Never put literal keys in config. Leave `credentials` out so the AWS SDK reads runtime credentials from `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN` for temporary credentials, shared AWS profiles, or an IAM role.

When you use custom variable names, pass `credentials` from `process.env` (including optional `credentials.sessionToken` for temporary tokens). ViteHub writes only the variable names into the build output and reads the values when the store starts, from the Cloudflare Worker env first and then `process.env`. Top-level keys fail with `BLOB_C0023`. A literal credential fails `vite dev` and the build with `BLOB_C0019`, and a missing runtime variable fails with `BLOB_RUNTIME_ENV_MISSING`. Read [Credentials](/docs/blob/configure#credentials).

For AWS S3 without stored keys on Cloudflare Workers (`binding`) or Vercel (`roleArn`), read [S3 and GCS without a stored key](/docs/blob/configure#s3-and-gcs-without-a-stored-key). These stores can run without the AWS SDK packages.

> [!WARNING]
> An explicit `driver: 's3'` store connects directly to the configured bucket or endpoint during `vite dev` and `nuxt dev`. Pointing it at a remote AWS bucket in development reads and writes real data. Use a dev bucket, local MinIO, or `fs` locally, or omit `driver` and infer S3 from `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_BUCKET` so development stays on local `fs` unless `remote: true` is set.

## MinIO object storage

Use MinIO to test real object storage, not a mounted folder, in Docker Compose or local staging. Install the same `@aws-sdk/*` packages as [S3-compatible object storage](#s3-compatible-object-storage), and set `blob: { driver: 'minio' }` in your ViteHub config.

```env [.env]
MINIO_ENDPOINT=http://minio:9000
MINIO_ROOT_USER=minio
MINIO_ROOT_PASSWORD=password
BLOB_BUCKET_NAME=vitehub-blob
```

ViteHub reads MinIO credentials from runtime env and hides them in generated output. It accepts `MINIO_ACCESS_KEY_ID` and `MINIO_SECRET_ACCESS_KEY`, and Docker Compose names such as `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD`. `driver: 'minio'` defaults to path-style requests, `us-east-1`, `http://localhost:9000`, and the `vitehub-blob` bucket. In production Docker, use managed `s3` or a production S3-compatible store, not a one-host Compose MinIO.

## Preview deployments

> [!WARNING]
> A Cloudflare Version URL uses the production resources of its Worker version, so it reads and writes production files ([Compare workflows](https://developers.cloudflare.com/workers/previews/compare-workflows/)).

A Cloudflare Preview uses only the bindings in the Wrangler `previews` block. Two Previews that bind the same `bucket_name` share files ([Resources and isolation](https://developers.cloudflare.com/workers/previews/resources/)). ViteHub does not write that block, so declare a preview bucket in `previews.r2_buckets` yourself.

For a separate preview Worker, set `BLOB_BUCKET_NAME` in its build and leave `bucketName` unset, or set `bucketName` to the preview bucket. `bucketName` wins over `BLOB_BUCKET_NAME`.

On Vercel, a preview uses the Blob store connected in the Preview environment ([Connecting a store to your projects](https://vercel.com/docs/vercel-blob#connecting-a-store-to-your-projects)). `vitehub provision run --host vercel` connects one store to Production, Preview, and Development, so previews share production files. To separate them, connect a second store to Preview in the Vercel dashboard. Read [Preview deployments share data](/docs/development/provisioning#preview-deployments-share-data).

Read [Cloudflare R2](/docs/blob/cloudflare-r2) or [private Vercel Blob storage](/docs/blob/vercel-blob) for setup and upload checks.
