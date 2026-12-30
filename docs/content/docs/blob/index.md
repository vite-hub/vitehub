---
title: Blob
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Save uploads and other files from your server, then read or serve them with the same code on every host.
navigation.order: 1
icon: i-lucide-files
---

::product-hero{install="vitehub add blob" headline="Store and serve uploads from your server." tagline="Save and serve files with `blob.put()` and `blob.handleUpload()` from `vite-hub/blob` on any host."}
  :landing-demo{name="blob"}
::

## How it works

::how-it-works
### [Save the upload](/docs/blob/server-api#upload-files)

The random suffix keeps two files with the same name apart.

```ts [server/api/avatars.post.ts] {5} fragment
const [error, files] = await blob.handleUpload(
  event,
  {
    formKey: 'files',
    put: { prefix: 'avatars', addRandomSuffix: true },
  },
)
```

| Uploaded file | Stored pathname |
| --- | --- |
| `ada.png` | `avatars/ada-3f9c1a7e.png` |
| `ada.png`, again | `avatars/ada-b04d52c8.png` |

### [Refuse the wrong file](/docs/blob/server-api#ensureblobblob-options)

ViteHub checks the size and type first. It does not store a refused file.

```ts [server/api/avatars.post.ts] {2} fragment
formKey: 'files',
ensure: { maxSize: '8MB', types: ['image'] },
put: { prefix: 'avatars', addRandomSuffix: true },
```

| Upload | Answer |
| --- | --- |
| `notes.pdf` | `400` `File type is invalid, must be: image` |
| A 12 MB photo | `400` `File size must be less than 8MB` |
::

## Use it when

| You need | Use |
| --- | --- |
| Uploads, images, exports, or binary files | Blob |
| Small values read by key | [KV](/docs/kv) |
| SQL tables, joins, or queries | [Database](/docs/database) |

## Hosts

::support-matrix{rows="blob"}
::

[Compare Blob hosts](/docs/blob/hosts).

## Limits

- Cloudflare R2: object keys cap at 1,024 UTF-8 bytes (`BLOB_PATHNAME_TOO_LONG`).
- Vercel Functions: request bodies cap at 4.5 MB (`413`). Direct uploads bypass this limit and require `BLOB_READ_WRITE_TOKEN` on Vercel Blob. OIDC alone cannot sign uploads.
- Local `fs` storage is single-host. `gcs` and `netlify-blobs` reject multipart uploads with `BLOB_OPERATION_UNSUPPORTED`.

See [Limits and errors](/docs/blob/limits-and-errors).

## Next

- [Upload your first file](/docs/blob/get-started)
- [Read the server API](/docs/blob/server-api)

::agent-only
Import `blob` from `vite-hub/blob` and `useUpload` from `vite-hub/blob/vue`. Enable with `vitehub add blob` (`blob: true` in `vitehub()`), and pass `--option blob.driver=<driver>` where the host needs an explicit driver.

Keep object keys and authorization in application code. `serve` needs `access: "public"`, which sends every object of the served store to anyone, or `authorize: true`, which requires an authenticated session. `put()` has no per-object `access`. Treat filesystem Blob storage as one-host storage.

Accept uploads with `blob.handleUpload(event, { ensure })` and authorize the request first. To bypass the host body cap, enable `direct: true` in `handleUpload()` and `useUpload()` and configure a store that signs uploads to the provider. Set `VITEHUB_SECRET` and follow the [provider signing and CORS setup](/docs/blob/server-api#direct-uploads). Vercel Blob needs `BLOB_READ_WRITE_TOKEN`; OIDC alone cannot sign. Filesystem and Netlify Blobs uploads still go through the app.

Destructure `[error, value]` only from methods that return `Result`. Return the `Response` from `blob.serve()` directly. `handleUpload()` can throw on invalid requests, such as a form with no files. Key codes: `BLOB_CONFLICT`, `BLOB_NOT_FOUND`, `BLOB_PATHNAME_TOO_LONG`, `BLOB_OPERATION_UNSUPPORTED`, `BLOB_OPERATION_FAILED`. Check `blob.capabilities` before calling optional features.

Prove upload, read, list, and delete with the selected driver.
::
