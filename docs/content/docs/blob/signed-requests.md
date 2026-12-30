---
title: Blob signed requests
description: Give a client a short-lived link to read or upload one file, with the size, type, and time limits that you set.
navigation.title: signed requests
navigation.order: 10
icon: i-lucide-upload
---

Use `blob.sign()` to give a client or provider short-lived direct access to one private file. The result has the URL, the HTTP method, and every header to send.

```ts [server/api/uploads/presign.post.ts]
import { blob } from 'vite-hub/blob'

const [sourceError, source] = await blob.sign('users/user/jobs/job/source.mp3', {
  method: 'GET',
  expiresIn: '6h',
  download: 'Interview with Ana.mp3',
})
if (sourceError) throw sourceError

const [uploadError, upload] = await blob.sign('users/user/jobs/job/source.mp3', {
  method: 'PUT',
  expiresIn: '15m',
  contentType: 'audio/mpeg',
  contentLength: 18_874_368,
  createOnly: true,
})
if (uploadError) throw uploadError
```

`expiresIn` is a duration such as `'15m'`, or a whole number of seconds. `download` makes the browser save the file with `Content-Disposition: attachment`, as it does for `blob.serve()`: `true` names the file after the last segment of the pathname, and a string sets the name.

Send `upload.headers` unchanged with the `PUT` body. `contentType` locks the MIME type into the signed request. `createOnly` makes the provider reject the upload when the file already exists. `contentLength` is the exact size of the file in bytes: the provider rejects a body of another size. The client sends a body of that size, so `upload.headers` does not list `Content-Length`. `maxSize`, such as `'8MB'`, limits the size of the body. A driver that cannot bind an option fails the request, so it never allows an overwrite or a larger file silently:

| Driver | `createOnly` | `contentLength` | `maxSize` | `download` |
| --- | --- | --- | --- | --- |
| `fs` | No | Yes | Yes | Yes |
| `cloudflare` | Yes | Yes | No | Yes |
| `vercel` | Yes | No | Yes | No `GET` |
| files-sdk drivers | No | No | No | When the provider can |

The `fs` driver, the `cloudflare` driver, the files-sdk drivers (`s3`, `minio`, `gcs`, `azure`, and the others that use files-sdk), and the `vercel` driver sign requests. The `vercel` driver signs a `PUT` only. It returns a request to the Vercel Blob API with a client token, as `@vercel/blob/client` uploads a file. The token binds the pathname, `contentType`, `maxSize`, `createOnly`, and the expiry, and it needs `BLOB_READ_WRITE_TOKEN`. A files-sdk driver signs a `GET` only when its provider gives a URL that expires after exactly `expiresIn` seconds. It signs a `PUT` only when its provider gives a direct upload URL. These drivers cannot bind `createOnly`. When the driver cannot sign the request, `blob.sign()` returns `BLOB_OPERATION_UNSUPPORTED`, and `error.data.reason` says why. It never returns a permanent public link instead. An `s3` or `gcs` store [without a stored key](/docs/blob/configure#s3-and-gcs-without-a-stored-key) signs only with a Vercel `roleArn`, for at most 3300 seconds. An `azure` store [without a stored key](/docs/blob/configure#azure-without-a-stored-key) signs for at most 604740 seconds (7 days minus one minute).

Cloudflare R2 signs with its S3-compatible HTTP credentials, even when reads and writes use a Workers binding. A binding alone cannot make a presigned URL, so set `accountId`, `accessKeyId`, `secretAccessKey`, and `bucketName` in runtime env. [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) expire after 1 second to 7 days. The [S3 compatibility contract](https://developers.cloudflare.com/r2/api/s3/api/) supports `If-None-Match` on `PutObject`.

## Signed links of `fs` stores

A file on disk has no URL of its own, so an `fs` store signs a link to the app: `/_vitehub/blob-signed/<store>/<pathname>`. ViteHub adds this route only when a store uses the `fs` driver, also for the local store of `vite dev`. The route checks the link. Then a `GET` reads the file through `blob.serve()`, with the same headers as the serve route, and a `PUT` writes it with `blob.put()`. Set `urlBaseUrl` on the store, such as `https://app.example`, to get an absolute URL. Without it, the URL starts with `/_vitehub/blob-signed/` on the current origin. When the app has a base URL, such as Nitro `baseURL: '/app'`, the route is under it, so add it to `urlBaseUrl`: `https://app.example/app`.

The link is signed with HMAC-SHA256. The key comes from `VITEHUB_SECRET` through `deriveSecret('vitehub:blob:sign')`. ViteHub does not read `NUXT_APP_SECRET`, so a Nuxt application sets `VITEHUB_SECRET` too. See [App secret](/docs/env/app-secret). The signature covers the method, the store, the pathname, the expiry, the `download` name of a `GET`, and the `contentType`, `maxSize`, and `contentLength` of a `PUT`. The route rejects a request that does not match its link:

| Request | Status | Code |
| --- | --- | --- |
| The link expired. | `403` | `BLOB_SIGNED_LINK_EXPIRED` |
| The URL, the method, or the `Content-Type` changed, the body is not `contentLength` bytes, or another secret signed the link. | `403` | `BLOB_SIGNED_LINK_INVALID` |
| The method is not `GET` or `PUT`. | `405` | `BLOB_SIGNED_LINK_INVALID` |
| The body is larger than `maxSize`. | `413` | `BLOB_SIGNED_BODY_TOO_LARGE` |

Without a root secret of at least 32 characters, `blob.sign()` returns `BLOB_OPERATION_FAILED` with `BLOB_SECRET_MISSING` in `cause`. Set `VITEHUB_SECRET` for `vite dev` too: the secret that ViteHub generates in development does not sign these links. The `fs` driver cannot bind `createOnly`.

> [!NOTE]
> A link works on another instance only when that instance has the same `VITEHUB_SECRET` and reads the same folder, such as a shared volume. Each instance derives the key from the secret, so a restart keeps the links valid.
