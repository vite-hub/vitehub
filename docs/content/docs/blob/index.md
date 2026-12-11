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
- [Direct uploads](/docs/blob/server-api#direct-uploads): pass `direct: true` so large files upload straight to R2, S3, or Vercel Blob.
- [Signed links](/docs/blob/signed-requests): issue expiring URLs with `blob.sign()` on `fs`, R2, and S3-compatible stores.
- [Errors as values](/docs/blob/limits-and-errors#handle-blob-errors): every call returns `[error, value]` with typed codes.
- [Agent Capability](/docs/blob/agent-capability): let an Agent read and write objects in the same store.

## Limits

- Cloudflare R2: object keys cap at 1,024 UTF-8 bytes (`BLOB_PATHNAME_TOO_LONG`).
- Vercel Functions: request bodies cap at 4.5 MB (`413`). Use `direct: true` for larger uploads.
- Local `fs` storage is single-host. `gcs` and `netlify-blobs` reject multipart uploads with `BLOB_OPERATION_UNSUPPORTED`.

See [Limits and errors](/docs/blob/limits-and-errors).

## Next

- [Upload your first file](/docs/blob/get-started)
- [Read the server API](/docs/blob/server-api)

::agent-only
Import `blob` from `vite-hub/blob` and `useUpload` from `vite-hub/blob/vue`. Enable with `vitehub add blob` (`blob: true` in `vitehub()`), and pass `--option blob.driver=<driver>` where the host needs an explicit driver.

Keep object keys and authorization in application code. `serve` needs `access: "public"`, which sends every object of the served store to anyone, or `authorize: true`, which requires an authenticated session. `put()` has no per-object `access`. Treat filesystem Blob storage as one-host storage.

Accept uploads with `blob.handleUpload(event, { ensure })` and authorize the request first. For files above the host body cap (4.5 MB on Vercel), pass `direct: true` to `handleUpload()` and `useUpload()`. Direct uploads need `VITEHUB_SECRET`, and a bucket CORS rule allowing `PUT` on R2, S3, GCS, or Azure; Netlify Blobs posts through the app.

All Blob methods return `[error, value]`. Key codes: `BLOB_CONFLICT`, `BLOB_NOT_FOUND`, `BLOB_PATHNAME_TOO_LONG`, `BLOB_OPERATION_UNSUPPORTED`, `BLOB_OPERATION_FAILED`. Check `blob.capabilities` before calling optional features.

Prove upload, read, list, and delete with the selected driver.
::
