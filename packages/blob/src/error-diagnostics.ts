import { defineErrors } from "@vite-hub/runtime"
import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"

import type { BlobOperation } from "./types.ts"

interface BlobErrorParams {
  detail?: string
  operation: BlobOperation
  store: string
}

export const blobErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/blob/diagnostics",
  codes: {
    BLOB_CONFLICT: {
      why: ({ detail, operation, store }: BlobErrorParams) => detail ?? `The Blob ${operation} operation conflicts with existing objects in the "${store}" store.`,
      fix: "Use a free pathname or empty folder. Pass `{ overwrite: true }` to `blob.copy()` or `media.move()`, or `{ force: true }` to `media.removeFolder()`. To update an existing object, read its latest contents, merge your changes, then retry `put()` with `ifMatch` set to its new `httpEtag`.",
    },
    BLOB_DELETE_PREFIX_EMPTY: {
      status: 400,
      why: "`delete({ prefix })` needs a non-empty prefix, so a missing value never empties a store.",
      fix: "Pass the prefix of the objects to delete, such as `blob.delete({ prefix: \"runs/42/\" })`. Use `list()` and `delete()` to empty a whole store.",
    },
    BLOB_INVALID_CURSOR: {
      why: "The Blob list cursor is not valid. It is not a cursor that a `list()` result of this store returned.",
      fix: "Pass the `cursor` of the last `list()` result of the same store, with the same `prefix` and `folded` options. Omit `cursor` to read the first page.",
    },
    BLOB_LIST_LIMIT_INVALID: {
      status: 400,
      why: ({ limit }: { limit: string }) => `The \`limit\` of \`list()\` is ${limit}. It must be a safe integer of 0 or more.`,
      data: ({ limit }: { limit: string }) => ({ limit }),
      fix: "Pass a `limit` that is a whole number of 0 or more, or omit it.",
    },
    BLOB_MULTIPART_PART_NUMBER_INVALID: {
      status: 400,
      why: ({ partNumber }: { partNumber: string }) => `The \`partNumber\` of \`uploadPart()\` is ${partNumber}. It must be an integer from 1 to 10000.`,
      fix: "Pass a `partNumber` from 1 to 10000 to `uploadPart()`. Number the parts from 1 in upload order.",
    },
    BLOB_NOT_FOUND: {
      why: ({ detail, operation, store }: BlobErrorParams) => detail ?? `The Blob ${operation} operation found no object in the "${store}" store.`,
      fix: "Check the pathname and the store. A route that throws this error answers 404.",
    },
    BLOB_OPERATION_FAILED: {
      why: ({ operation, store }: BlobErrorParams) => `The Blob ${operation} operation failed on the "${store}" store.`,
      fix: "Read `error.cause` for the provider error. Retry when the provider is available again.",
    },
    BLOB_PATHNAME_INVALID: {
      status: 400,
      why: ({ issue, kind, pathname }: { issue: string, kind: "pathname" | "prefix", pathname: string }) => `Invalid blob ${kind} ${JSON.stringify(pathname)}: it ${issue}.`,
      fix: "Pass a non-empty pathname that names an object. Remove control characters, broken Unicode, `%` followed by two hex digits after decoding, and `.` or `..` segments.",
    },
    BLOB_PATHNAME_TOO_LONG: {
      why: ({ bytes, limit }: { bytes: number, limit: number }) => `The pathname is ${bytes} bytes in UTF-8. Cloudflare R2 accepts object keys of at most ${limit} bytes.`,
      fix: "Use a shorter pathname. Cloudflare R2 accepts object keys of at most 1,024 bytes in UTF-8, after `prefix` and `addRandomSuffix`.",
    },
    BLOB_PUT_ACCESS_INVALID: {
      status: 400,
      why: "`access` is not a `put()` option. One object cannot be private on its own: the store and `blob.serve` decide who may read it.",
      fix: "Remove `access` from the `put()` options. Keep private files in a store that `blob.serve` does not serve, or serve it with `blob.serve.authorize: true`. On Vercel Blob, set `access` on the store in the Vite config.",
    },
    BLOB_READ_LIMIT_INVALID: {
      status: 400,
      why: ({ maxBytes }: { maxBytes: string }) => `The \`maxBytes\` of \`get()\` is ${maxBytes}. It must be a safe integer of 0 or more.`,
      data: ({ maxBytes }: { maxBytes: string }) => ({ maxBytes }),
      fix: "Pass `maxBytes` as a whole number of bytes, 0 or more, or omit it.",
    },
    BLOB_READ_TOO_LARGE: {
      status: 413,
      why: ({ maxBytes, pathname }: { maxBytes: number, pathname: string }) => `Blob ${pathname} is larger than the limit of ${maxBytes} bytes that \`get()\` was given.`,
      data: ({ maxBytes, pathname }: { maxBytes: number, pathname: string }) => ({ maxBytes, pathname }),
      fix: "Refuse the request, raise `maxBytes`, or read the object in pieces with `blob.stream(pathname, { range })`.",
    },
    BLOB_RESERVED_PATH: {
      status: 403,
      why: ({ operation, pathname }: { operation: string, pathname: string }) => `The ${operation} operation cannot change ${pathname}. ViteHub owns the paths under \`_vitehub/\`.`,
      fix: "Use another pathname. Read access (get, head) stays open.",
    },
    BLOB_SIGN_CONTENT_LENGTH_INVALID: {
      status: 400,
      why: "`contentLength` of `blob.sign()` must be a non-negative safe integer in bytes.",
      fix: "Pass the exact size of the file in bytes, such as `blob.sign(pathname, { method: \"PUT\", contentLength: file.size, expiresIn: \"15m\" })`, or omit `contentLength`.",
    },
    BLOB_SIGN_EXPIRES_IN_INVALID: {
      status: 400,
      why: "`expiresIn` of `blob.sign()` must be a positive whole number of seconds or a duration such as \"15m\".",
      fix: "Pass `expiresIn` as a duration, for example `blob.sign(pathname, { method: \"GET\", expiresIn: \"5m\" })`.",
    },
    BLOB_SIGN_MAX_SIZE_INVALID: {
      status: 400,
      why: ({ maxSize }: { maxSize: string }) => `\`maxSize\` of \`blob.sign()\` is ${maxSize}. It must be a size such as "8MB".`,
      fix: "Pass `maxSize` as a whole number and a unit, for example `\"8MB\"`. The units are `B`, `KB`, `MB`, and `GB`.",
    },
    BLOB_STORE_ACCESS_MISMATCH: {
      status: 502,
      why: ({ access, detail }: { access: string, detail: string }) => `The Vercel Blob store refused a write with \`access: "${access}"\`: ${detail}.`,
      fix: "Match `access` to the Vercel Blob store of this token, for example `blob: { driver: \"vercel\", access: \"private\" }`. Add `serve: { access: \"public\" }` only if anyone may read the files through the app. Without explicit store access, public serving writes public objects, which private stores reject.",
    },
    BLOB_STORE_READ_ONLY: {
      status: 400,
      why: "A read-only Blob handle signs `GET` requests only.",
      fix: "Call `sign()` with `method: \"PUT\"` on a writable handle from `blob.store(name)`. A handle from `blob.store(name, { mode: \"read\" })` signs `GET` requests only.",
    },
  },
})


export const blobErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/blob/diagnostics",
  codes: {
    // Operation errors. The CLI, the Console, and Agents call the `blob.*` operations. `runBlobOperation()` gives each code an HTTP status.
    BLOB_DISABLED: {
      why: "Blob is disabled in this runtime.",
      fix: "Set `blob` in `vitehub()` to `true` or to a Blob config. With `@vite-hub/blob` alone, add `hubBlob()` to the Vite plugins and do not pass `false` to it.",
    },
    BLOB_DOWNLOAD_TOO_LARGE: {
      why: ({ limit, pathname, size }: { limit: number, pathname: string, size?: number }) => size === undefined
        ? `Blob ${pathname} is larger than ${limit} bytes. The blob operations return at most ${limit} bytes.`
        : `Blob ${pathname} is ${size} bytes. The blob operations return at most ${limit} bytes.`,
      fix: "Download larger files with `blob.get()` in the app or with the tools of the provider.",
    },
    BLOB_EXISTS: {
      why: ({ pathname, store }: { pathname: string, store: string }) => `Blob ${pathname} already exists in store ${store}.`,
      fix: "Pass `overwrite: true` to `blob.put` to replace it, or use another pathname.",
    },
    BLOB_FS_DEFAULT_FOLDER_INVALID: withFix("Use letters, digits, underscores, or hyphens in the store name, with dots only between groups of those characters. Set BLOB_FS_BASE to a folder with a name, or set base directly on the fs store."),
    BLOB_FS_WRITE_STALLED: {
      why: "Multipart output write made no progress.",
      fix: "Check that the disk of the `fs` store folder, `.vitehub/data/blob` by default, has free space and accepts writes. Then complete the multipart upload again.",
    },
    BLOB_INVALID_INPUT: {
      why: ({ limit, operation, problem }: { limit?: number, operation?: string, problem: "base64" | "data" | "limit" | "pathname" | "pathname-length" | "prefix-length" }) => ({
        base64: "The file data is not valid base64.",
        data: "The put operation requires file data.",
        limit: `limit must be at most ${limit}.`,
        pathname: `The ${operation} operation requires a pathname.`,
        "pathname-length": "The pathname is too long.",
        "prefix-length": "The prefix is too long.",
      })[problem],
      fix: "Pass a `pathname` of at most 1,024 characters, a `prefix` of at most 1,024 characters, a `limit` of at most 250, and, for `blob.put`, the file as base64 in `data`.",
    },
    BLOB_OBJECT_CHANGED_DURING_READ: {
      why: ({ step }: { step: "contents" | "metadata" | "response" }) => step === "response"
        ? "Blob changed repeatedly while preparing its response."
        : `Blob changed while reading its filesystem ${step}.`,
      fix: "Retry the call when the other writes to the same pathname end. Another request or process wrote the object while ViteHub read it.",
    },
    BLOB_PUT_STREAM_INVALID: {
      why: ({ expected, problem }: { expected?: number, problem: "chunk" | "length" }) => problem === "length"
        ? `The ReadableStream body does not have the declared contentLength of ${expected} bytes.`
        : "The ReadableStream body emitted a chunk that is not a typed array or a DataView.",
      fix: "Pass the exact byte length of the stream in `contentLength`, and emit `Uint8Array` or other typed array chunks from the `ReadableStream`.",
    },
    BLOB_STORE_NOT_FOUND: {
      why: ({ name, stores }: { name: string, stores: string }) => `Blob store "${name}" was not found. Stores: ${stores}.`,
      fix: "Pass `store` with one of the store names that the message lists, or add the store to `blob.stores` in the Vite config.",
    },
    BLOB_UPLOAD_TOO_LARGE: {
      why: ({ limit, size }: { limit: number, size: number }) => `The file is ${size} bytes. The blob operations accept at most ${limit} bytes.`,
      fix: "Upload larger files from the application or with the tools of the provider.",
    },
    // Option errors. `handleUpload()` throws them before it reads the request.
    BLOB_UPLOAD_MAX_FILES_INVALID: {
      why: ({ maxFiles }: { maxFiles: number }) => `\`maxFiles\` of \`handleUpload()\` is ${maxFiles}. It must be a positive integer.`,
      fix: "Pass `maxFiles` as a whole number of 1 or more, such as `blob.handleUpload(event, { maxFiles: 5 })`, or omit it to accept any number of files.",
    },
    // Config errors
    BLOB_STORES_SHARE_LOCATION: {
      why: ({ left, location, right }: { left: string, location: string, right: string }) => `The Blob stores "${left}" and "${right}" use the same storage: ${location}. Each store reads, lists, and serves the objects of the other.`,
      fix: "Give each store of `blob.stores` its own storage: another `base` folder that is not inside the folder of another `fs` store, another R2 `binding` and `bucketName`, another bucket or container, or another Vercel Blob store with its own token. Or remove one of the two stores and use one store for both.",
    },
    BLOB_SUPABASE_CONFIG_INVALID: withFix("Set `bucket` to an existing bucket. Copy the S3 endpoint and region from Supabase Storage settings into `SUPABASE_S3_ENDPOINT` and `SUPABASE_S3_REGION`."),
    BLOB_UNKNOWN_STORE_OPTION: {
      why: ({ driver, key, path }: { drivers: readonly string[], driver?: string, key: string, path: string }) => driver
        ? `\`${path}.${key}\` is not an option of the \`${driver}\` Blob driver.`
        : `\`${path}.${key}\` is not an option of a Blob store without \`driver\`. ViteHub picks the driver from the host and would ignore it.`,
      fix: ({ drivers, driver, key }: { drivers: readonly string[], driver?: string, key: string, path: string }) => drivers.length && !driver
        ? `Set \`driver\` to ${drivers.map(name => `"${name}"`).join(" or ")}, which reads \`${key}\`.`
        : drivers.length
          ? `Remove \`${key}\`, or set \`driver\` to ${drivers.map(name => `"${name}"`).join(" or ")}, which reads it.`
          : `Remove \`${key}\`. A Blob store takes \`driver\`, \`remote\`, and the options of its driver. The top-level \`blob\` object also takes \`serve\`, \`images\`, and \`stores\`.`,
    },
    // Runtime errors. Drivers, the runtime, and the CLI throw them for a setup or an argument that ViteHub cannot use.
    BLOB_CLI_USAGE_INVALID: withFix("Change the command as the message says. `vitehub blob <command> --help` lists the arguments and options."),
    BLOB_DIRECT_UPLOAD_OPTION_INVALID: withFix("Remove `put.access`, `put.cacheControl`, `put.contentLength`, and `put.metadata` from `handleUpload({ direct: true })`. A signed `PUT` cannot carry them. Set access on the store, or store the metadata in your own record in `onCompleted`."),
    BLOB_DRIVER_PACKAGE_MISSING: withFix("Install the package that the message names with the command in the message. Or set another `driver` on the store."),
    BLOB_EDGE_CACHE_MAX_AGE_INVALID: withFix("Pass `edgeCache.maxAge` in seconds as a positive integer, for example `blob.serve(request, pathname, { edgeCache: { maxAge: 3600 } })`."),
    BLOB_FEDERATED_BINDING_MISSING: withFix("Add a `federated_credentials` binding with the name that the store's `binding` option gives to the Wrangler config, then deploy. The binding has no local signer: test the store in a Preview or a deployed Worker."),
    BLOB_FS_PATH_UNSAFE: withFix("Use a pathname inside the store, without `..` segments or a `.vitehub` folder. Remove symbolic links and hard links from the `fs` store folder, which is `.vitehub/data/blob` by default."),
    BLOB_IMAGE_INPUT_UNSUPPORTED: withFix("Use a JPEG, PNG, WebP, or GIF image within the limits that the message names, and request `webp`, `jpeg`, or `png`, not AVIF. For larger images, raise `blob.images.maxPixels` when the host has the memory, or set `blob.images.transformer` to `\"sharp\"` or `\"cloudflare-images\"`."),
    BLOB_IMAGE_TRANSFORMER_MISSING: withFix("Install the package that the message names, for example `pnpm add sharp` or `pnpm add @cf-wasm/photon`, or add the Cloudflare Images binding to the Worker. Its name is `IMAGES`, or the value of `blob.images.binding`."),
    BLOB_KEYLESS_OPTIONS_INVALID: withFix("Use one way to reach the bucket. On Cloudflare, set `binding` to a `federated_credentials` binding. On Vercel, set `roleArn` for S3, `workloadIdentityProvider` for GCS, or `tenantId` and `clientId` for Azure. On an Azure host, set `managedIdentity`. Remove the stored keys, and for S3 and GCS also `endpoint`. Set `region` on an S3 store."),
    BLOB_LIST_CURSOR_REPEATED: withFix("Retry the list call. If it fails again, report it at https://github.com/vite-hub/vitehub/issues with the driver name and the message."),
    BLOB_MEDIA_ARGUMENT_INVALID: withFix("Change the argument of the `media` call as the message says. For example, a crop name has letters, digits, `_`, or `-`, and a crop aspect looks like `\"16:9\"`."),
    BLOB_MULTIPART_UPLOAD_UNKNOWN: withFix("Pass the `pathname` and `uploadId` that `blob.createMultipartUpload()` returned to `blob.resumeMultipartUpload()`, and pass the parts that `uploadPart()` returned to `complete()`. A completed or aborted upload does not exist anymore. Start a new one."),
    BLOB_NETLIFY_CONTEXT_MISSING: withFix("Run the app on Netlify or with `netlify dev`, which give the Netlify Blobs context. Off Netlify, set `siteID` and `token` on the `netlify-blobs` store."),
    BLOB_NETLIFY_DEPLOY_ID_MISSING: withFix("Run the app in a Netlify deploy, which gives the deploy ID and the region, or remove `deployScoped: true` from the `netlify-blobs` store."),
    BLOB_NETLIFY_DEPLOY_REGION_MISSING: withFix("Run the app in a Netlify deploy, which gives the deploy ID and the region, or remove `deployScoped: true` from the `netlify-blobs` store."),
    BLOB_NETLIFY_LIST_RESPONSE_INVALID: withFix("Check the `siteID` and `token` of the `netlify-blobs` store, then retry. A status of 401 or 403 means that the token cannot read the store. If the response stays invalid, report it at https://github.com/vite-hub/vitehub/issues with the message."),
    BLOB_NETLIFY_STRONG_CONSISTENCY_UNAVAILABLE: withFix("Remove `consistency: \"strong\"` from the `netlify-blobs` store. This environment has no uncached Netlify edge URL."),
    BLOB_OIDC_EXCHANGE_FAILED: withFix("Check that the AWS role, the Google Workload Identity provider, or the Microsoft Entra app registration trusts the OIDC issuer of the Vercel team, and that it allows this project and environment. Then check its permissions on the bucket or container. The message names the host and the HTTP status."),
    BLOB_OIDC_TOKEN_MISSING: withFix("Run the app on Vercel with OIDC Federation, which gives each Function an OIDC token. A local process has no token: run `vercel env pull` to get `VERCEL_OIDC_TOKEN`, or use another store in development."),
    BLOB_PROVISION_RESPONSE_INVALID: withFix("Run `vitehub provision run --host cloudflare` or `vitehub provision run --host vercel` again. If it fails again, check the provider status and the API token, then report it at https://github.com/vite-hub/vitehub/issues with the message."),
    BLOB_R2_BINDING_MISSING: withFix("Add an `r2_buckets` entry with this binding to the Wrangler config, or set `binding` on the `cloudflare` store to an existing binding. The default binding is `BLOB`. A build with a Cloudflare preset adds the binding to `wrangler.json`."),
    BLOB_R2_BUCKET_NAME_MISSING: withFix("Set `BLOB_BUCKET_NAME` in the runtime environment, or set `bucketName` on the `cloudflare` store. Without an R2 binding, the store uses the R2 HTTP API, which needs the bucket name."),
    BLOB_R2_LIST_PAGE_INVALID: withFix("Retry the list call. If it fails again, report it at https://github.com/vite-hub/vitehub/issues with the message."),
    BLOB_RUNTIME_ENV_MISSING: withFix("Set the env variable that the message names in the server environment, with the same value as at build time. The Blob config read it from `process.env` at build time, and ViteHub reads it again at runtime."),
    BLOB_SECRET_MISSING: withFix("Set `VITEHUB_SECRET` in the runtime environment to at least 32 characters. Generate one with `openssl rand -base64 32`. Give every instance that serves the store the same value."),
    BLOB_SIGNED_BODY_TOO_LARGE: withFix("Send a smaller body, or sign the link with a larger `maxSize`."),
    BLOB_SIGNED_LINK_EXPIRED: withFix("Sign a new link with `blob.sign()`. Pass a larger `expiresIn` when the client needs more time."),
    BLOB_SIGNED_LINK_INVALID: withFix("Send the request with the `method`, `url`, and `headers` that `blob.sign()` returned, unchanged. The server that answers must have the same `VITEHUB_SECRET` as the server that signed the link."),
    BLOB_STORE_HANDLE_NESTED: withFix("Call `store()` on the `blob` export, for example `blob.store(\"media\")`, not on a handle that `blob.store()` returned."),
    BLOB_STORE_MODE_INVALID: withFix("Pass `{ mode: \"read\" }` or `{ mode: \"write\" }` to `blob.store(name, options)`, or omit `mode` for a writable handle."),
    BLOB_VERCEL_PROVISION_STORE_ID_MISSING: withFix("Run `vitehub provision run --host vercel` again. If it fails again, check the provider status and the API token, then report it at https://github.com/vite-hub/vitehub/issues with the message."),
    BLOB_VERCEL_PROVISION_STORE_MISSING: withFix("Run `vitehub provision run --host vercel` again. If it fails again, check the provider status and the API token, then report it at https://github.com/vite-hub/vitehub/issues with the message."),
    BLOB_VERCEL_RETRY_ABORTED: withFix("This is a ViteHub bug. Report it at https://github.com/vite-hub/vitehub/issues with the message and your Vite config."),
    BLOB_VERCEL_STORE_ENVIRONMENTS_MISSING: withFix("In the Vercel dashboard, connect the Blob store to the project for the Production, Preview, and Development environments. Then run `vitehub provision run --host vercel` again."),
    BLOB_VERCEL_THROTTLE_CALLBACK_INVALID: withFix("This is a ViteHub bug. Report it at https://github.com/vite-hub/vitehub/issues with the message and your Vite config."),
    // Published numbered errors.
    BLOB_C0001: {
      why: ({ driver }: { driver: string }) => `\`blob.driver\` ${driver} is not a Blob driver.`,
      fix: "Set `blob.driver` to a supported driver, for example `\"fs\"`, `\"cloudflare\"`, `\"vercel\"`, `\"netlify-blobs\"`, `\"minio\"`, or `\"s3\"`. Check the spelling.",
    },
    BLOB_C0002: withFix("Set `blob.serve.headers` to an object of header names and string values, for example `{ \"Cache-Control\": \"public, max-age=300\" }`."),
    BLOB_C0003: withFix("Make each value in `blob.serve.headers` a string, for example `\"public, max-age=300\"`. Write a number as a string."),
    BLOB_C0004: withFix("Use a valid HTTP header in `blob.serve.headers`. A header name has no spaces or colons, and a value has no line breaks."),
    BLOB_C0005: withFix("Set `blob.serve` to an object that says who may read the files: `{ access: \"public\" }` when anyone may read every object of the store, or `{ authorize: true }` to require a signed-in Auth session. `serve: true` was removed because it made every object public."),
    BLOB_C0006: withFix("Set `blob.serve.store` to a key of `blob.stores`, or remove it to serve the `default` store."),
    BLOB_C0007: withFix("Set `blob` in the Vite config to an object, for example `{ driver: \"fs\" }`, or to `false`."),
    BLOB_C0008: withFix("Add a `default` store to `blob.stores`, for example `stores: { default: { driver: \"fs\" } }`."),
    BLOB_C0009: withFix("If you set `token` in the Blob config, set `BLOB_READ_WRITE_TOKEN` in the runtime environment. Otherwise, on Vercel, connect a Blob store to the project, so that it gets `BLOB_STORE_ID`. Off Vercel, set `BLOB_READ_WRITE_TOKEN` in the runtime environment."),
    BLOB_C0010: withFix("Set `MINIO_ACCESS_KEY_ID`, `MINIO_ACCESS_KEY`, `MINIO_ROOT_USER`, or `AWS_ACCESS_KEY_ID` in the runtime environment, or set `accessKeyId` on the `minio` store."),
    BLOB_C0011: withFix("Set `MINIO_SECRET_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_ROOT_PASSWORD`, or `AWS_SECRET_ACCESS_KEY` in the runtime environment, or set `secretAccessKey` on the `minio` store."),
    BLOB_C0012: withFix("Set `blob.serve.authorize: true`, and export an `authorize` function from `server/blob.ts`. Do not put the function in the Vite config."),
    BLOB_C0013: withFix("Set `blob.stores` to an object of named stores, for example `{ default: { driver: \"fs\" } }`."),
    BLOB_C0014: withFix("Set `jurisdiction` on the `cloudflare` store, or `R2_JURISDICTION`, to `\"eu\"`, `\"fedramp\"`, or `\"us\"`. Remove it for a bucket without a jurisdiction."),
    BLOB_C0015: withFix("Change `blob.images` as the message says, for example `{ transformer: \"sharp\", quality: 80, sizes: [320, 640, 1280] }`. Set `blob.images: false` to turn image variants off."),
    BLOB_C0016: withFix("Set `blob.serve.anonymous` to `true` or `false`. It needs `blob.serve.authorize: true` and an `authorize` export in `server/blob.ts`."),
    BLOB_C0017: withFix("Set `remote` to `true` or `false`, or remove it."),
    BLOB_C0018: withFix("Set a hosted `driver` on the store, for example `\"cloudflare\"` or `\"vercel\"`, or remove `remote: true`."),
    BLOB_C0019: withFix("Move the credential to an env variable and reference `process.env.<NAME>` (for example `credentials: { secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }`). ViteHub embeds only the variable name and reads it at runtime, so set it in both build and server environments (values loaded via `loadEnv()` must be copied into `process.env`), or omit the option if the driver reads its own env variable such as `AWS_SECRET_ACCESS_KEY`."),
    BLOB_C0020: withFix("Give the credential a distinct value in the build environment, or omit the option when the driver reads its own env variable (`AWS_SECRET_ACCESS_KEY` for `s3`, `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` for `minio`)."),
    BLOB_C0021: withFix("Set either `blob.serve.access: \"public\"` (anyone reads all objects) or `blob.serve.authorize: true` with an `authorize` export in `server/blob.ts` (private files). `authorize: false` does not make the route public."),
    BLOB_C0022: withFix("Remove `access: \"public\"` from the Vercel Blob store so objects stay private behind the authorized serve route, or switch to `blob.serve.access: \"public\"` if all objects are public."),
    BLOB_C0023: withFix("Move `accessKeyId`, `secretAccessKey`, and `sessionToken` into `credentials`, or omit the store config to infer S3 from `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_BUCKET`."),
    BLOB_B0001: withFix("Set `blob.serve.authorize: true` so the serve route invokes `authorize` in `server/blob.ts`, or remove the `authorize` export."),
    BLOB_B0002: withFix("Set `auth: true` in `vitehub()` and create `server/auth.ts`. With `@vite-hub/blob` alone, add `hubAuth()` from `@vite-hub/auth/vite` to the Vite plugins. Or remove `blob.serve.authorize`."),
    BLOB_B0003: withFix("Keep one `server/blob` file. Delete or merge the other files that the message lists."),
    BLOB_B0004: withFix("Install the packages that the message names with the command in the message. Or set another `driver` on the store."),
    BLOB_B0005: withFix("Install sharp with `pnpm add sharp`. Or set `blob.images.transformer` to `\"auto\"`, `\"photon\"`, or `\"passthrough\"`."),
    BLOB_B0006: withFix("Export an `authorize` function from `server/blob.ts`, or remove `blob.serve.anonymous`."),
    BLOB_B0007: withFix("Install Photon with `pnpm add @cf-wasm/photon`. Or set `blob.images.transformer` to `\"auto\"`, `\"sharp\"`, or `\"passthrough\"`."),
  },
})
