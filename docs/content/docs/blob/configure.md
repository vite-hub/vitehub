---
title: Blob configuration
description: Set up Blob Stores, the optional route that serves files, and the options for each storage provider.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Store configuration

A Blob Store holds files. Configure one default store, or define named stores with `blob.stores`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      stores: {
        default: { driver: 'fs' },
        reports: { driver: 'vercel', access: 'private' },
      },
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
        stores: {
          default: { driver: 'fs' },
          reports: { driver: 'vercel', access: 'private' },
        },
      },
    }),
  ],
})
```
:::
::

| Shape | Description |
| --- | --- |
| `blob: false` | Turns Blob off. |
| `blob: BlobStoreConfig` | One default store with a `driver` and its provider options. Without a driver, ViteHub picks S3 when the build has `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_BUCKET`. Otherwise it picks Cloudflare R2, Netlify Blobs, Vercel Blob, or the local filesystem from the host and runtime env. In `vite dev`, an inferred store stays local unless it sets `remote: true`. See [Use the real store in development](#use-the-real-store-in-development). |
| `blob: { stores: Record<string, BlobStoreConfig> }` | Named stores. `stores.default` is required. Each store needs its own storage, or config resolution fails with `BLOB_STORES_SHARE_LOCATION`. |
| `blob: { serve: false }` | No serve route. This is the default. |
| `blob: { serve: { access: 'public' } }` | Adds a Nitro route at `/_vitehub/blob/**` that sends every file of the default store to anyone. |
| `blob: { serve: { authorize: true } }` | Adds the same route, but each request needs a signed-in Auth session. |
| `blob: { serve: { access?, authorize?, route?, store?, publicBaseUrl?, headers?, anonymous? } }` | Adds a Nitro route. Set exactly one of `access: 'public'` and `authorize: true`, or the build fails with `BLOB_C0021`. `route` defaults to `/_vitehub/blob` and `store` to `default`. `publicBaseUrl` changes the public URLs. `headers` adds static response headers. `anonymous: true` also sends signed-out requests to the `authorize` export. |

> [!WARNING]
> The serve route sends each file from the app origin with the content type that the uploader sent. It serves HTML, SVG, XML, and multipart types in a CSP sandbox, so they run no script. A middleware `Content-Security-Policy` does not remove the sandbox. When users who are not fully trusted can upload, set `publicBaseUrl` to an origin that has no app cookies, and limit [`ensure.types`](/docs/blob/server-api#ensureblobblob-options) to the types that your app needs. Read [Serve a transformed object](/docs/blob/server-api#serve-a-transformed-object).

### Use the real store in development

`vite dev` keeps Blob local by default. When ViteHub infers S3 (from `S3_*`) or Vercel Blob (from `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN`, or the Vercel host) for a store without `driver`, `vite dev` uses local `fs` in `.vitehub/data/blob`.

In `vite dev` and `nuxt dev`, a store with `driver: 'cloudflare'` or a store that infers that driver from the Cloudflare host uses the dev runner's local R2 binding when available. Without a binding, the Node runner falls back to `fs` (`.vitehub/data/blob` for the default store, `.vitehub/data/blob-<name>` for named stores). With Miniflare, declare a local `r2_buckets` entry matching the store's `binding`, or Miniflare reports a missing binding instead of falling back to `fs`.

Set `remote: true` to use the real store in `vite dev`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { blob: { remote: true } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ blob: { remote: true } })],
})
```
:::
::

::warning
Writes from `vite dev` then change real data. On first use, the dev server prints `Blob store "default" is remote`, and `vitehub inspect definitions --kind blob` shows `Development: Remote`.
::

`remote` affects `vite dev` only; builds ignore it. Any explicit `driver` other than `cloudflare` always connects directly in `vite dev`. On a `cloudflare` store, `remote: true` switches `vite dev` from the local binding to the real R2 bucket over HTTP. Set `remote` per named store in `blob.stores`. Non-boolean values fail with `BLOB_C0017`, and `remote: true` with `fs` fails with `BLOB_C0018`.

### Protect served objects

The serve route is not public unless you set `serve.access: 'public'`. `serve.authorize: false` does not make it public: it fails with `BLOB_C0021`. Set `serve.authorize: true` to require a signed-in [Auth](/docs/auth) session before ViteHub reads the store. Enable Auth and define `server/auth.ts`, or the build fails with `BLOB_B0002`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    auth: true,
    blob: { serve: { route: '/photos', authorize: true } },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    auth: true,
    blob: { serve: { route: '/photos', authorize: true } },
  })],
})
```
:::
::

To decide each request yourself, export `authorize` from `server/blob.ts`. It gets `{ event, request, session, user }` and returns `true`, `false`, or a `Response`. `event` is the H3 event of the serve route, so the callback can pass it to your own server functions, such as a lookup that caches on `event.context`.

```ts [server/blob.ts]
import type { BlobServeAuthorize } from 'vite-hub/blob/types'

export const authorize: BlobServeAuthorize = ({ request, user }) =>
  new URL(request.url).pathname.startsWith(`/photos/${user.id}/`)
```

The callback results:

- No session: JSON `401`.
- `false`: `403`.
- A `Response`: that response, unchanged.

ViteHub checks access before it reads the store and before it answers `304`, so a cached `ETag` cannot skip the check. Browsers send the session cookie with `<img src>`, so image tags need no extra headers. Allowed responses use `Cache-Control: private, no-cache` unless `serve.headers` sets `Cache-Control`.

If `server/blob.ts` exports `authorize` but `serve.authorize` is not `true`, the build fails with `BLOB_B0001`. Restart the dev server after you add or remove `server/blob.ts`.

### Share objects with signed-out readers

To share a file with anyone who has its link, set `serve.anonymous: true` with `serve.authorize: true`. Signed-out requests then reach `authorize` too, with `session` and `user` set to `null`. Type the export as `BlobServeAnonymousAuthorize` so TypeScript makes you check `user` first.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    auth: true,
    blob: { serve: { route: '/files', authorize: true, anonymous: true } },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vitehub({
    auth: true,
    blob: { serve: { route: '/files', authorize: true, anonymous: true } },
  })],
})
```
:::
::

```ts [server/blob.ts]
import type { BlobServeAnonymousAuthorize } from 'vite-hub/blob/types'

export const authorize: BlobServeAnonymousAuthorize = ({ request, user }) => {
  const pathname = new URL(request.url).pathname
  if (pathname.startsWith('/files/public/')) return true
  return user !== null && pathname.startsWith(`/files/${user.id}/`)
}
```

`false` returns JSON `401` when signed out and `403` when signed in. A `Response` is returned unchanged. Without this option, signed-out requests never reach the callback, so a callback written for `authorize: true` can expect a user. `anonymous: true` without `authorize: true` fails with `BLOB_C0016`. Without an `authorize` export, the build fails with `BLOB_B0006`.

## Serve blob-backed assets

Set `serve` to add a Nitro route that sends stored files to the browser through `blob.serve()`. It is off by default. Each route says who may read the files: `access: 'public'` sends every file of the store to anyone who has its URL, and `authorize: true` requires a signed-in session (see [Protect served objects](#protect-served-objects)). Keep private files in a store that the route does not serve, or use `authorize: true`. `put()` has no `access` option: one file cannot be private in a public store, and `put()` with `access` returns `BLOB_PUT_ACCESS_INVALID`.

A store that the route does not serve keeps files private only when it has its own storage. Two stores on one storage location share every object, so the route would also send the files of the other store. `vite dev`, `nuxt dev`, and the build fail with `BLOB_STORES_SHARE_LOCATION` when two stores of `blob.stores` resolve to the same location. The message names both stores and the location.

| Driver | Two stores share a location when they have |
| --- | --- |
| `fs` | The same `base` after path resolution, so `./files` and `files/` match, or one `base` inside the other. |
| `cloudflare` | The same `binding`, which is `BLOB` by default, or the same bucket and jurisdiction. Remote R2 in `vite dev` uses the account instead of the binding. The local fallback folder also counts. |
| `s3`, `minio` | The same `bucket` on the same endpoint, including an endpoint from `AWS_ENDPOINT_URL_S3` or `AWS_ENDPOINT_URL` when the SDK uses that default. |
| `gcs` | The same `bucket`. |
| `azure` | The same `container` at the same service endpoint. Without an explicit endpoint, the account can come from the Azure environment. |
| `netlify-blobs` | The same `name` and scope on the same site. The site can come from `NETLIFY_BLOBS_CONTEXT`. |
| `vercel` | The same store ID, from `BLOB_STORE_ID` or a read-write token. An explicit `token` takes priority over `BLOB_STORE_ID`. |

No driver has a key prefix option, so two stores cannot split one bucket. Before you serve files, verify that your deployed stores use separate storage. This check uses the config and environment at config time. It cannot see two R2 bindings that your own Wrangler config points at one bucket, two folders that a symlink joins, or one Azure account that two stores name in different ways, such as `accountName` and a connection string. It cannot verify values supplied only at runtime or by an SDK profile, or which store Vercel uses if OIDC falls back to a read-write token at runtime.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { blob: { driver: 'fs', serve: { access: 'public' } } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ blob: { driver: 'fs', serve: { access: 'public' } } })],
})
```
:::
::

The route uses `/_vitehub/blob` by default. This path does not collide with your routes, static assets, or framework asset folders. For URLs that your users see, set `serve.route`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      driver: 's3',
      bucket: 'app-assets',
      serve: {
        access: 'public',
        route: '/assets',
        headers: {
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      },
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
        serve: {
          access: 'public',
          route: '/assets',
          headers: {
            'Cache-Control': 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      },
    }),
  ],
})
```
:::
::

Use `serve.headers` for cache, security, and CORS headers. Content headers such as `Content-Type`, `Content-Length`, and `ETag` always come from Blob metadata. A `400`, `404`, or `405` gets only the `Access-Control-` headers.

When your own middleware checks access before the serve route, use `private, no-cache`, not `no-store`:

- `no-cache`: the browser keeps its copy and asks again on each use. Your check runs on every request, and an unchanged file answers `304` with no body.
- `no-store`: the browser keeps nothing and downloads the full file on every visit.

The generated Nitro route maps `${route}/**` to the selected Blob Store. It is a Fetchable route, `{ fetch(request) }`. Nitro supplies the raw pathname after `${route}`, also when the app has a `baseURL`, and the route returns the `Response` of `blob.store(storeName).serve(request, pathname)` as it is. The default route is a safe framework default. It is not a recommendation that every app expose public assets under `/api`.

The `304` needs an `ETag` from the driver. A file without one downloads in full each time.

The route also serves [image variants](/docs/blob/media#image-variants), such as `${route}/posts/cover.jpg?w=640&fmt=webp`.

Files from the served store include a URL. When set, `serve.publicBaseUrl` replaces the Nitro `baseURL` as the prefix before `serve.route`. Include the public origin and any mount path in `serve.publicBaseUrl` to generate absolute URLs. Without it, the URL is the route path including the Nitro `baseURL`.

## Seed files

Seed files are the starting files of the app, such as the poster and captions of a demo video. Put them in `server/seed/blob/`, in the folders of their pathnames:

```txt [Files]
server/seed/blob/
  video/receiving-a-delivery.mp4
  video/receiving-a-delivery.en.vtt
  video/receiving-a-delivery-poster.jpg
```

Start `vite dev`, then upload the files to the default store:

```bash [Terminal]
pnpm vitehub seed blob
```

The pathname is the path in the folder, so `server/seed/blob/video/receiving-a-delivery.mp4` is the blob `video/receiving-a-delivery.mp4`. The store sets the content type from the extension, such as `video/mp4` or `text/vtt`. Files that start with `.` are skipped. Each file can have up to 8 MiB, like `vitehub blob put`. The command uploads each file again on every run.

Without `--remote`, `vitehub seed` writes the stores of the running dev server. With `--remote`, it writes the deployed app at `--url`, or at `vitehub({ publicUrl })`. Only the default store has seed files. `pnpm vitehub seed` also runs the [Database](/docs/database/manage-data#seed-data) and [KV](/docs/kv/configure#seed-values) seeds.

## Image variants

`images` sets how the serve route makes image variants. Without it, the `auto` transformer uses the Cloudflare Images binding when the Worker has one, sharp when it is installed, and the original otherwise.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      driver: 'fs',
      serve: { access: 'public' },
      images: { transformer: 'sharp', sizes: [320, 640, 1280, 1920], quality: 70 },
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
        driver: 'fs',
        serve: { access: 'public' },
        images: { transformer: 'sharp', sizes: [320, 640, 1280, 1920], quality: 70 },
      },
    }),
  ],
})
```
:::
::

| Option | Type | Description |
| --- | --- | --- |
| `transformer` | `'auto' \| 'sharp' \| 'photon' \| 'cloudflare-images' \| 'passthrough'` | Defaults to `auto`: the Worker `images` binding, sharp, or on Workers `@cf-wasm/photon` when installed, else passthrough. `sharp` fails the build without sharp. `photon` uses `@cf-wasm/photon` on Workers and Node and fails the build without it. `cloudflare-images` adds the Worker `images` binding. |
| `binding` | `string` | Cloudflare Images binding name. Defaults to `IMAGES`. |
| `sizes` | `number[]` | Widths and heights that variants snap to. Defaults to 16 through 3840. |
| `quality` | `number` | Default quality for lossy formats, 1 to 100. Defaults to 75. |
| `maxPixels` | `number` | Largest source that `photon` decodes, in pixels. Defaults to 4,000,000. Only with `transformer: 'photon'`. See [Photon on Workers and Node](/docs/blob/media#photon-on-workers-and-node). |

Set `images: false` to always serve originals. `images` applies to every store.

## Provider options

A driver is the storage service a store uses. `driver` selects which options apply.

> [!WARNING]
> Keep credentials in Server Env or provider secrets. The tables show every config field, but do not commit secrets to Vite config.

### Credentials

ViteHub writes the resolved Blob config into the server bundle. It never writes a credential there. A credential is an option such as `secretAccessKey`, `token`, `accountKey`, `connectionString`, `sasToken`, `key`, or `credentials.private_key`, and also the access key id that goes with a secret key. ViteHub also treats these values as credentials:

- A URL option with a user name, password, or query, such as an Azure `endpoint` with a SAS token.
- An option that the driver tables below do not show, such as Google OAuth fields in `credentials` or `oauth`.

Give a credential in one of two ways:

- Leave the option out, and set the env variable that the driver reads at runtime. For example, `s3` uses the AWS SDK credential chain, which reads `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
- Set the option to an env variable with `process.env`. ViteHub finds the variable that holds the value at build time, writes only its name into the output, and reads it again when the store starts. Set the variable for the build and for the server. On Cloudflare Workers, ViteHub reads the Worker env first, so a Worker secret works without `process.env`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      stores: {
        default: { driver: 'fs' },
        media: {
          driver: 's3',
          bucket: 'media',
          region: 'eu-west-1',
          credentials: {
            accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID!,
            secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY!,
          },
        },
      },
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
        stores: {
          default: { driver: 'fs' },
          media: {
            driver: 's3',
            bucket: 'media',
            region: 'eu-west-1',
            credentials: {
              accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID!,
              secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY!,
            },
          },
        },
      },
    }),
  ],
})
```

:::
::

A literal credential, or a value that no env variable holds, fails `vite dev` and the build with [`BLOB_C0019`](/docs/blob/diagnostics/blob_c0019). At build time, ViteHub looks only in `process.env`. A value that `loadEnv()` reads from a `.env` file is not there, so set the variable in the shell or CI, or copy the `loadEnv()` result into `process.env` first. A variable that the build used but the server does not have fails when the store starts, with [`BLOB_RUNTIME_ENV_MISSING`](/docs/blob/diagnostics/blob_runtime_env_missing). ViteHub reads the variable as it is: a value that the config changes, such as a private key with `\n` replaced by line breaks, does not match. Put the final value in the variable, or use `keyFilename` for Google Cloud Storage.

The value must be in exactly one env variable at build time. When two variables hold the same value, ViteHub cannot tell which one the config reads, and `vite dev` and the build fail with [`BLOB_C0020`](/docs/blob/diagnostics/blob_c0020). This also applies when two options, such as a MinIO user and password, have the same value. Give each variable a different value, or remove the other variable from the build environment.

### Local filesystem

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `driver` | `'fs'` | Required | Local filesystem storage. |
| `base` | `string` | `BLOB_FS_BASE` or `.vitehub/data/blob` | Storage folder. A named store without `base` uses a sibling folder with `-<name>` added to the folder name, such as `.vitehub/data/blob-avatars`. |
| `urlBaseUrl` | `string` | None | Origin of the links that `blob.sign()` returns, such as `https://app.example`. Add the base URL of the app when it has one, such as `https://app.example/app`. Without it, the links start with `/_vitehub/blob-signed/`. |

ViteHub uses the same folder rule for the Node development fallback of a `cloudflare` store. Store names used to generate folders can contain letters (`A-Z`, `a-z`), digits, underscores, and hyphens, with dots between groups of these characters. `BLOB_FS_BASE` must name a folder, not a filesystem root, when ViteHub needs to generate a sibling folder.

When you upgrade an existing named `fs` store without `base`, set `base` to the previous `BLOB_FS_BASE` value (or `.vitehub/data/blob` if it was not set) to keep reading existing files. To use the new folder instead, move that store's files there before you switch paths.

Use filesystem storage on one machine with one process. Each object is the file at its pathname in the folder. Like S3 and R2, the store can hold both `docs` and `docs/a.txt`. On a serverless host, it is not durable or shared. [Signed links](/docs/blob/signed-requests#signed-links-of-fs-stores) need `VITEHUB_SECRET`. For several instances, use an object store. On the Node host, with `VITEHUB_INSTANCES` above 1, a server with an `fs` store fails at boot with `RUNTIME_R0017`.

### Cloudflare R2

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `driver` | `'cloudflare'` | Required | Cloudflare R2. |
| `binding` | `string` | `BLOB` | Runtime R2 binding name. |
| `bucketName` | `string` | R2 or Blob bucket env | Bucket for the generated R2 binding and HTTP fallback. |
| `jurisdiction` | `'eu' \| 'fedramp' \| 'us'` | `R2_JURISDICTION` or `CLOUDFLARE_R2_JURISDICTION` env | Bucket [R2 jurisdiction](/docs/blob/hosts#jurisdictional-buckets) for the binding, provisioning, and the S3 API host. |
| `accountId` | `string` | Cloudflare account env | Account id for HTTP fallback. |
| `accessKeyId` | `string` | R2 access-key env | HTTP fallback access key. |
| `secretAccessKey` | `string` | R2 secret-key env | HTTP fallback secret. |
| `defaultUrlExpiresIn` | `number` | Files SDK default | Default signed URL lifetime in seconds. |
| `publicBaseUrl` | `string` | None | Public or CDN base URL for objects, instead of signed URLs when supported. |

The runtime binding takes precedence. HTTP credentials are used when no active binding exists. ViteHub reads them only for HTTP access and signed URLs, so a server with the binding does not need the HTTP credential variables. Unless `remote: true` is set, a `cloudflare` store in `vite dev` uses the dev runner's emulated R2 binding when it has one, or the local `fs` driver on the Node runner, instead of the HTTP credentials; with `remote: true`, `vite dev` uses the real R2 bucket over HTTP. See [Use the real store in development](#use-the-real-store-in-development).

### Vercel Blob

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `driver` | `'vercel'` | Required | Vercel Blob. |
| `access` | `'private' \| 'public'` | `'public'` when `serve: { access: 'public' }` serves the store, else `'private'` | Provider access of every object in the store. A public object has a public Vercel Blob URL. `'public'` on a store that `serve: { authorize: true }` serves fails with `BLOB_C0022`. |
| `allowOverwrite` | `boolean` | `true` | Allows writes to replace an existing pathname. |
| `downloadTimeout` | `string` | Provider default | Download timeout as a duration, such as `'30s'`. A bare number fails with `RUNTIME_DURATION_INVALID`. |
| `token` | `string` | OIDC with `BLOB_STORE_ID`, then `BLOB_READ_WRITE_TOKEN` | Vercel Blob read-write token. Without it, ViteHub uses Vercel OIDC when `BLOB_STORE_ID` is set, else `BLOB_READ_WRITE_TOKEN`. |

A configured token that matches `BLOB_READ_WRITE_TOKEN` is hidden at build time and read from that variable at runtime. A configured token from another env variable is read from that variable. A configured token always wins over OIDC. See [Credentials](#credentials). Read [Vercel Blob credentials](/docs/blob/vercel-blob#create-the-store-and-connect-it).

### Netlify Blobs

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `driver` | `'netlify-blobs'` | Required | Netlify Blobs. |
| `name` | `string` | `vitehub-blob` | Netlify store name. |
| `consistency` | `'eventual' \| 'strong'` | Provider default | Netlify read consistency. |
| `deployScoped` | `boolean` | Provider default | Limits the store to the active deploy. |
| `siteID` | `string` | Netlify runtime env | Netlify site id, when the runtime does not inject one. |
| `token` | `string` | Netlify runtime env | Netlify access token, when the runtime does not inject one. |

### S3 and S3-compatible providers

The `s3` and `minio` drivers share options. Their required fields differ.

| Driver | Required fields | ViteHub defaults |
| --- | --- | --- |
| `s3` | `bucket` | None |
| `minio` | None | Bucket `vitehub-blob`, endpoint `http://localhost:9000`, region `us-east-1`, and `forcePathStyle: true` |

| Option | Drivers | Type | Description |
| --- | --- | --- | --- |
| `driver` | All | provider literal | One driver from the table above. |
| `bucket` | All | `string` | Bucket name. Optional only for `minio`. |
| `endpoint` | All | `string` | Overrides the provider endpoint. |
| `region` | All | `string` | Provider region. |
| `forcePathStyle` | All | `boolean` | Uses path-style bucket URLs instead of virtual-hosted URLs. |
| `publicBaseUrl` | All | `string` | Public or CDN base URL for objects. |
| `defaultUrlExpiresIn` | All | `number` | Default signed URL lifetime in seconds. |
| `credentials` | `s3` | `{ accessKeyId, secretAccessKey, sessionToken? }` | AWS-compatible credential object. |
| `binding` | `s3` | `string` | Name of a Cloudflare `federated_credentials` binding with `provider: "aws"`. See [S3 and GCS without a stored key](#s3-and-gcs-without-a-stored-key). |
| `roleArn` | `s3` | `string` | AWS role that ViteHub assumes with the Vercel OIDC token. See [S3 and GCS without a stored key](#s3-and-gcs-without-a-stored-key). |
| `accessKeyId` | `minio` | `string` | Access key. |
| `secretAccessKey` | `minio` | `string` | Secret key. |

MinIO reads credentials from `MINIO_ACCESS_KEY_ID`, `MINIO_ACCESS_KEY`, `MINIO_ROOT_USER`, or `AWS_ACCESS_KEY_ID`, and the matching secret-key variables. The `s3` driver also reads the SDK credential sources. Set `credentials`, `accessKeyId`, and `secretAccessKey` only from env variables. See [Credentials](#credentials).

The `s3` driver takes its keys in `credentials`. A top-level `accessKeyId`, `secretAccessKey`, or `sessionToken`, as NuxtHub's `s3` driver used, fails with `BLOB_C0023`.

A store without a `driver` uses `s3` when the build has NuxtHub's variables: `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_BUCKET`, with `S3_REGION` and `S3_ENDPOINT` when they are set. These variables come before the host, as in NuxtHub. The build output has only the variable names, and the server reads the keys when the store starts. An `S3_ENDPOINT` without `S3_BUCKET` does not select `s3`: set `bucket`.

### Google Cloud Storage

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `driver` | `'gcs'` | Yes | Google Cloud Storage. |
| `bucket` | `string` | Yes | Bucket name. |
| `credentials` | `{ client_email, private_key }` | No | Service-account credentials. |
| `keyFilename` | `string` | No | File with service-account credentials. |
| `projectId` | `string` | No | Google Cloud project. |
| `binding` | `string` | No | Name of a Cloudflare `federated_credentials` binding with `provider: "gcp"`. See [S3 and GCS without a stored key](#s3-and-gcs-without-a-stored-key). |
| `workloadIdentityProvider` | `string` | No | Google Workload Identity provider that trusts the Vercel OIDC issuer, as `projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. |
| `serviceAccount` | `string` | No | Service account that the `workloadIdentityProvider` token impersonates. |
| `defaultUrlExpiresIn` | `number` | No | Default signed URL lifetime in seconds. |
| `publicBaseUrl` | `string` | No | Public or CDN base URL for objects. |

### S3 and GCS without a stored key

An `s3` or `gcs` store can reach its bucket without an access key or a service account key. Each request runs with a short-lived credential from the host.

On Cloudflare Workers, add a [`federated_credentials` binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/federated-credentials/) in `nitro.cloudflare.wrangler`, and set `binding` on the store to its name. The binding signs each request outside the Worker. ViteHub does not add the binding for you.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: {
      federated_credentials: [
        { binding: 'MEDIA_AWS', provider: 'aws', role_arn: 'arn:aws:iam::123456789012:role/media', region: 'eu-west-1' },
        { binding: 'MEDIA_GCP', provider: 'gcp', workload_identity_provider: 'projects/123456789012/locations/global/workloadIdentityPools/workers/providers/cloudflare' },
      ],
    },
  },
},
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts] fragment
nitro: {
  cloudflare: {
    wrangler: {
      federated_credentials: [
        { binding: 'MEDIA_AWS', provider: 'aws', role_arn: 'arn:aws:iam::123456789012:role/media', region: 'eu-west-1' },
        { binding: 'MEDIA_GCP', provider: 'gcp', workload_identity_provider: 'projects/123456789012/locations/global/workloadIdentityPools/workers/providers/cloudflare' },
      ],
    },
  },
},
```
:::
::

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      stores: {
        default: { driver: 's3', bucket: 'media', region: 'eu-west-1', binding: 'MEDIA_AWS' },
        archive: { driver: 'gcs', bucket: 'archive', binding: 'MEDIA_GCP' },
      },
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
        stores: {
          default: { driver: 's3', bucket: 'media', region: 'eu-west-1', binding: 'MEDIA_AWS' },
          archive: { driver: 'gcs', bucket: 'archive', binding: 'MEDIA_GCP' },
        },
      },
    }),
  ],
})
```
:::
::

On Vercel, turn on [OIDC Federation](https://vercel.com/docs/oidc) and make the AWS role or the Google Workload Identity provider trust the issuer of your Vercel team. ViteHub exchanges the OIDC token of the Function for credentials, and renews them 5 minutes before they expire.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: {
      stores: {
        default: { driver: 's3', bucket: 'media', region: 'eu-west-1', roleArn: 'arn:aws:iam::123456789012:role/media' },
        archive: {
          driver: 'gcs',
          bucket: 'archive',
          workloadIdentityProvider: 'projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel',
          serviceAccount: 'blob@app.iam.gserviceaccount.com',
        },
      },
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
        stores: {
          default: { driver: 's3', bucket: 'media', region: 'eu-west-1', roleArn: 'arn:aws:iam::123456789012:role/media' },
          archive: {
            driver: 'gcs',
            bucket: 'archive',
            workloadIdentityProvider: 'projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel',
            serviceAccount: 'blob@app.iam.gserviceaccount.com',
          },
        },
      },
    }),
  ],
})
```
:::
::

These stores use the provider's HTTP API directly and need only the `files-sdk` package, not the AWS or Google SDK. An S3 store needs `region`. A store cannot mix a binding or an identity with `credentials`, `keyFilename`, `endpoint`, or `forcePathStyle`: the build fails with [`BLOB_KEYLESS_OPTIONS_INVALID`](/docs/blob/diagnostics/blob_keyless_options_invalid). ViteHub never falls back to a stored key.

| | Cloudflare `binding` | Vercel `roleArn` (S3) | Vercel `workloadIdentityProvider` (GCS) |
| --- | --- | --- | --- |
| Put, get, head, list, delete, copy, ranges | Yes | Yes | Yes |
| `overwrite: false` and `ifMatch` | Yes | Yes | Yes |
| Multipart uploads | No | No | No |
| `blob.sign()` | No | Yes, for at most 3300 seconds | No |
| `url()` without `publicBaseUrl` | `null` | Signed URL | `null` |

A Cloudflare binding never gives the Worker a key, so the store cannot sign a URL. Temporary AWS credentials last one hour, so a signed URL can live at most 3300 seconds: a longer `expiresIn` returns `BLOB_OPERATION_UNSUPPORTED`, and a larger `defaultUrlExpiresIn` fails the build. Before it signs, ViteHub renews the credentials when the URL would outlive them. A GCS store without a key has no Google identity that can sign. Serve these objects with `blob.serve()` or a `publicBaseUrl`.

When the store cannot reach the provider, the call returns `BLOB_OPERATION_FAILED` with a cause:

- [`BLOB_FEDERATED_BINDING_MISSING`](/docs/blob/diagnostics/blob_federated_binding_missing): the Worker env has no binding with that name. The binding has no local version, so `wrangler dev` cannot run the store. Test it in a deployed Worker, or use another store in development.
- [`BLOB_OIDC_TOKEN_MISSING`](/docs/blob/diagnostics/blob_oidc_token_missing): the process has no Vercel OIDC token. Run `vercel env pull` to get `VERCEL_OIDC_TOKEN` locally.
- [`BLOB_OIDC_EXCHANGE_FAILED`](/docs/blob/diagnostics/blob_oidc_exchange_failed): AWS STS or Google STS refused the token. The message names the host and the HTTP status. It never holds the token or the response body.

### Azure Blob Storage

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `driver` | `'azure'` | Yes | Azure Blob Storage. |
| `container` | `string` | Yes | Container name. |
| `accountName` | `string` | No | Storage account name. |
| `accountKey` | `string` | No | Account key. |
| `connectionString` | `string` | No | Azure connection string. Sets auth and the endpoint. |
| `sasToken` | `string` | No | Shared access signature. |
| `endpoint` | `string` | No | Overrides the Blob service endpoint. |
| `managedIdentity` | `boolean` | No | Uses the managed identity of the Azure host. See [Azure without a stored key](#azure-without-a-stored-key). |
| `tenantId` | `string` | No | Microsoft Entra tenant of the app registration that trusts the Vercel OIDC issuer. Needs `clientId`. |
| `clientId` | `string` | No | Client ID of the user-assigned managed identity, or of the app registration in `tenantId`. |
| `defaultUrlExpiresIn` | `number` | No | Default signed URL lifetime in seconds. |
| `publicBaseUrl` | `string` | No | Public or CDN base URL for objects. |

#### Azure without a stored key

An `azure` store can use a Microsoft Entra identity instead of an account key, connection string, or SAS token. Give the identity the **Storage Blob Data Contributor** role on the storage account. The store needs `accountName`, and it never falls back to a stored key, even when the `AZURE_STORAGE_*` variables have one.

On App Service, Azure Functions, Container Apps, AKS, or a virtual machine, turn on the managed identity of the host and set `managedIdentity`. For a user-assigned identity, also set `clientId` to its client ID.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: { driver: 'azure', accountName: 'mystorage', container: 'media', managedIdentity: true },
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
      blob: { driver: 'azure', accountName: 'mystorage', container: 'media', managedIdentity: true },
    }),
  ],
})
```
:::
::

On Vercel, turn on [OIDC Federation](https://vercel.com/docs/oidc/azure), and add a federated credential for your project to an app registration in Microsoft Entra. Set its audience to the default of Vercel, `https://vercel.com/<team>`. Then set `tenantId` and `clientId` from the app registration:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    blob: { driver: 'azure', accountName: 'mystorage', container: 'media', tenantId: '<tenant-id>', clientId: '<client-id>' },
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
      blob: { driver: 'azure', accountName: 'mystorage', container: 'media', tenantId: '<tenant-id>', clientId: '<client-id>' },
    }),
  ],
})
```
:::
::

Reads, writes, multipart uploads, and `blob.sign()` work as with an account key. A signed URL uses a user delegation SAS. The SDK starts the 7-day delegation key one minute early to allow for clock differences. Set `expiresIn` and `defaultUrlExpiresIn` to at most 604740 seconds. If the role covers only the container, also give the identity the **Storage Blob Delegator** role on the storage account, or signing fails.

A store that mixes an identity with a stored key fails the build with [`BLOB_KEYLESS_OPTIONS_INVALID`](/docs/blob/diagnostics/blob_keyless_options_invalid). On Vercel, a missing or refused token gives the same [`BLOB_OIDC_TOKEN_MISSING`](/docs/blob/diagnostics/blob_oidc_token_missing) and [`BLOB_OIDC_EXCHANGE_FAILED`](/docs/blob/diagnostics/blob_oidc_exchange_failed) causes as S3 and GCS. Cloudflare has no `federated_credentials` provider for Azure, so a Worker still needs a stored key.
