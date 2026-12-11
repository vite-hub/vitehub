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

## What you get

- [Validated uploads](/docs/blob/server-api#upload-files): check sizes and MIME types with `blob.handleUpload()` after authorizing the request.
- [Direct uploads](/docs/blob/server-api#direct-uploads): send large files straight to the provider. Set `direct: true` on the route and client, and use a store that can sign uploads.
- [Signed links](/docs/blob/signed-requests): issue expiring URLs with `blob.sign()` on `fs`, R2, and S3-compatible stores.
- [Errors as values](/docs/blob/limits-and-errors#handle-blob-errors): `Result` methods return `[error, value]` with typed error codes. `blob.serve()` returns a `Response`. Request validation can still throw.
- [Agent Capability](/docs/blob/agent-capability): let an Agent read and write objects in the same store.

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
