import { checkBlobDriverHealth, checkBlobStorageHealth, createBlobStorage, registerBlobStorageHealthCheck } from "../storage.ts"
import { blobStoreResult, unknownBlobStoreError } from "../errors.ts"
import { createUploadHandler, handleBlobMultipartUpload, handleBlobUpload } from "../upload.ts"
import { createLazyBlobMedia } from "../media/lazy.ts"
import { blobStoreMode, readonlyBlobStorage } from "../readonly.ts"
import { resolveRuntimeBlobSecrets, resolveRuntimeMinioBlobStore, resolveRuntimeVercelBlobStore } from "../config.ts"
import { createDriver as createCloudflareR2NativeDriver, getCloudflareDevFallback, getOptionalBucket } from "../drivers/cloudflare-native.ts"

import { fsCapabilities } from "../capabilities.ts"
import { blobStoreCapabilities } from "../internal/store-capabilities.ts"
import { blobRuntimeEnv, getBlobRuntimeConfig, getNamedBlobRuntimeStorage, peekBlobRuntimeConfig, resolveNamedBlobRuntimeStorage } from "./state.ts"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import type { Result } from "@vite-hub/runtime"

import type { BlobCapabilities } from "../capabilities.ts"

import type { BlobDeletePrefixOptions, BlobDeletePrefixResult, BlobDriverAdapter, BlobErrorCode, BlobMultipartUpload, BlobObject, BlobOperation, BlobStorage, BlobStoreName, BlobStoreOptions, ReadonlyBlobStorage, ResolvedBlobModuleOptions, ResolvedBlobStoreConfig, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"

const driverModules = {
  azure: "azure",
  cloudflare: "cloudflare",
  fs: "fs",
  gcs: "gcs",
  minio: "minio",
  "netlify-blobs": "netlify-blobs",
  s3: "s3",
  vercel: "vercel",
} satisfies Record<ResolvedBlobStoreConfig["driver"], string>

async function importRuntimeDriver(config: ResolvedBlobStoreConfig) {
  if (config.driver === "cloudflare") {
    const local = getCloudflareDevFallback(config)
    if (local) return { ...await importRuntimeDriverModule(local), name: config.driver }
    const nativeDriver = createCloudflareR2NativeDriver(config)
    let fallbackDriver: Promise<BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig>> | undefined
    const activeDriver = async () => {
      if (getOptionalBucket(config)) return nativeDriver
      fallbackDriver ||= importRuntimeDriverModule(config).catch((error: unknown) => {
        fallbackDriver = undefined
        throw error
      })
      return fallbackDriver
    }
    return {
      name: config.driver,
      options: config,
      get capabilities() {
        return blobStoreCapabilities(config)
      },
      createMultipartUpload: async (pathname, options) => (await activeDriver()).createMultipartUpload!(pathname, options),
      resumeMultipartUpload: async (pathname, uploadId) => (await activeDriver()).resumeMultipartUpload!(pathname, uploadId),
      copy: async (from, to) => (await activeDriver()).copy!(from, to),
      delete: async pathnames => (await activeDriver()).delete(pathnames),
      get: async pathname => (await activeDriver()).get(pathname),
      getArrayBuffer: async pathname => (await activeDriver()).getArrayBuffer(pathname),
      getBounded: async (pathname, maxBytes) => (await activeDriver()).getBounded!(pathname, maxBytes),
      getStream: async (pathname, options) => (await activeDriver()).getStream!(pathname, options),
      head: async pathname => (await activeDriver()).head(pathname),
      list: async options => (await activeDriver()).list(options),
      put: async (pathname, body, options) => (await activeDriver()).put(pathname, body, options),
      putIf: async (pathname, body, options, condition) => (await activeDriver()).putIf!(pathname, body, options, condition),
      sign: (pathname, options, context) => nativeDriver.sign!(pathname, options, context),
    } satisfies BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig>
  }

  return importRuntimeDriverModule(config)
}

async function importRuntimeDriverModule<Config extends ResolvedBlobStoreConfig>(config: Config) {
  const isSourceRuntime = typeof import.meta !== "undefined"
    && typeof import.meta.url === "string"
    && import.meta.url.endsWith(".ts")

  const moduleName = driverModules[config.driver]
  const modulePath = isSourceRuntime
    ? new URL(`../drivers/${moduleName}.ts`, import.meta.url).href
    : `@vite-hub/blob/drivers/${moduleName}`
  // SAFETY: The driver name selects the module whose factory accepts this config.
  const module = await import(modulePath) as { createDriver: (options: Config) => BlobDriverAdapter<Config> }
  return module.createDriver(config)
}

function resolveRuntimeBlobStore(configured: ResolvedBlobStoreConfig): ResolvedBlobStoreConfig {
  const store = resolveRuntimeBlobSecrets(configured, blobRuntimeEnv())
  if (store.driver === "minio") {
    return resolveRuntimeMinioBlobStore(store, process.env)
  }
  if (store.driver === "vercel") {
    return resolveRuntimeVercelBlobStore(store, process.env)
  }
  return store
}

async function createConfiguredBlobStorage(config: ResolvedBlobModuleOptions, name: string): Promise<BlobStorage> {
  const resolvedConfig = {
    ...config,
    store: resolveRuntimeBlobStore(config.store),
  }
  const driver: BlobDriverAdapter<ResolvedBlobStoreConfig> = await importRuntimeDriver(resolvedConfig.store)
  const storage = createBlobStorage(driver, name, {
    ...(config.images === undefined ? {} : { images: config.images }),
    url: pathname => servedBlobUrl(name, pathname),
  })
  registerBlobStorageHealthCheck(storage, () => checkBlobDriverHealth(driver))
  return storage
}

function joinServedBlobUrl(...parts: string[]): string {
  const [first, ...rest] = parts.filter(Boolean)
  if (!first) return ""
  const base = first.replace(/\/+$/, "")
  const path = rest.map(part => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/")
  if (!base) return path ? `/${path}` : "/"
  return path ? `${base}/${path}` : base
}

function encodeServedBlobPath(pathname: string): string {
  return pathname.split("/").map(segment => encodeURIComponent(segment)).join("/")
}

async function servedBlobUrl(name: string, pathname: string): Promise<string | undefined> {
  const config = await getBlobRuntimeConfig()
  const serve = config && typeof config === "object" ? config.serve : undefined
  if (!serve || serve.store !== name) return undefined
  return joinServedBlobUrl(serve.publicBaseUrl || "/", serve.route, encodeServedBlobPath(pathname))
}

async function withServedBlobUrl(name: string, object: BlobObject): Promise<BlobObject> {
  const url = await servedBlobUrl(name, object.pathname)
  return url ? { ...object, url } : object
}

function resolveBlobStorageConfig(config: false | ResolvedBlobModuleOptions, name: string) {
  if (!config) throw blobErrorDiagnostics.BLOB_DISABLED()
  const stores = config.stores || { default: config.store }
  const store = Object.hasOwn(stores, name) ? stores[name] : undefined
  if (!store) throw unknownBlobStoreError(name, stores)
  return { ...(config.images === undefined ? {} : { images: config.images }), store, stores: { default: store, [name]: store } }
}

async function resolveStorage(name = "default"): Promise<BlobStorage> {
  const test = getViteHubTestMode()
  if (test) {
    const config = resolveBlobStorageConfig(await getBlobRuntimeConfig(), name)
    return test.backend(`blob:${name}`, async () => {
      const store = { base: await test.directory(`blob-${name}`), driver: "fs" } as const
      return await createConfiguredBlobStorage({ ...config, store, stores: { default: store, [name]: store } }, name)
    })
  }
  return resolveNamedBlobRuntimeStorage(name, async (config) => {
    return await createConfiguredBlobStorage(resolveBlobStorageConfig(config, name), name)
  })
}

async function resolveStorageResult(operation: BlobOperation, name: string): Promise<Result<BlobStorage, BlobErrorCode>> {
  return await blobStoreResult(operation, name, () => resolveStorage(name))
}

export async function checkBlobStoreHealth(name: string): Promise<void> {
  await checkBlobStorageHealth(await resolveStorage(name))
}

function withServedMultipartUrl(name: string, upload: BlobMultipartUpload): BlobMultipartUpload {
  return {
    ...upload,
    async complete(parts, options) {
      const [error, object] = await upload.complete(parts, options)
      return error ? [error, undefined] : [undefined, await withServedBlobUrl(name, object)]
    },
  }
}

export function configuredBlobCapabilities(name: string): BlobCapabilities {
  const { store } = resolveBlobStorageConfig(peekBlobRuntimeConfig(), name)
  return getViteHubTestMode() ? fsCapabilities : blobStoreCapabilities(store)
}

function runtimeBlobCapabilities(name: string): BlobCapabilities {
  return getNamedBlobRuntimeStorage(name)?.capabilities ?? configuredBlobCapabilities(name)
}

function createRuntimeBlobStorage(name = "default"): BlobStorage {
  function deleteObjects(pathnames: string | string[]): Promise<Result<void, BlobErrorCode>>
  function deleteObjects(options: BlobDeletePrefixOptions): Promise<Result<BlobDeletePrefixResult, BlobErrorCode>>
  async function deleteObjects(target: string | string[] | BlobDeletePrefixOptions): Promise<Result<void | BlobDeletePrefixResult, BlobErrorCode>> {
    const [error, storage] = await resolveStorageResult("delete", name)
    if (error) return [error, undefined]
    if (typeof target === "object" && !Array.isArray(target)) return storage.delete(target)
    return storage.delete(target)
  }
  const storage: BlobStorage = {
    get capabilities() {
      return runtimeBlobCapabilities(name)
    },
    media: createLazyBlobMedia(() => resolveStorageResult("media", name)),
    async copy(from, to, options) {
      const [resolutionError, storage] = await resolveStorageResult("copy", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, object] = await storage.copy(from, to, options)
      return error ? [error, undefined] : [undefined, await withServedBlobUrl(name, object)]
    },
    async createMultipartUpload(pathname, options) {
      const [resolutionError, resolved] = await resolveStorageResult("multipart", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, upload] = await resolved.createMultipartUpload(pathname, options)
      return error ? [error, undefined] : [undefined, withServedMultipartUrl(name, upload)]
    },
    handleMultipartUpload: (event, options) => handleBlobMultipartUpload(storage, event, options, name),
    handleUpload: createUploadHandler(async (event, options) => {
      if (options.direct) {
        const [error] = await resolveStorageResult("upload", name)
        if (error) return [error, undefined]
      }
      return handleBlobUpload(storage, event, options, name)
    }),
    async resumeMultipartUpload(pathname, uploadId) {
      const [resolutionError, resolved] = await resolveStorageResult("multipart", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, upload] = await resolved.resumeMultipartUpload(pathname, uploadId)
      return error ? [error, undefined] : [undefined, withServedMultipartUrl(name, upload)]
    },
    delete: deleteObjects,
    async get(pathname, options) {
      const [error, storage] = await resolveStorageResult("get", name)
      return error ? [error, undefined] : storage.get(pathname, options)
    },
    async head(pathname) {
      const [resolutionError, storage] = await resolveStorageResult("head", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, object] = await storage.head(pathname)
      return error ? [error, undefined] : [undefined, object && await withServedBlobUrl(name, object)]
    },
    async list(options) {
      const [resolutionError, storage] = await resolveStorageResult("list", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, result] = await storage.list(options)
      return error
        ? [error, undefined]
        : [undefined, { ...result, items: await Promise.all(result.items.map(object => withServedBlobUrl(name, object))) }]
    },
    async put(pathname, body, options) {
      const [resolutionError, storage] = await resolveStorageResult("put", name)
      if (resolutionError) return [resolutionError, undefined]
      const [error, object] = await storage.put(pathname, body, options)
      return error ? [error, undefined] : [undefined, await withServedBlobUrl(name, object)]
    },
    async sign(pathname, options) {
      const [error, storage] = await resolveStorageResult("sign", name)
      return error ? [error, undefined] : storage.sign(pathname, options)
    },
    async serve(request, pathname, options) {
      const [error, storage] = await resolveStorageResult("serve", name)
      if (error) throw error
      return storage.serve(request, pathname, options)
    },
    async stream(pathname, options) {
      const [error, storage] = await resolveStorageResult("get", name)
      return error ? [error, undefined] : storage.stream(pathname, options)
    },
    async url(pathname) {
      const [error, storage] = await resolveStorageResult("get", name)
      return error ? [error, undefined] : storage.url(pathname)
    },
    store: selectRuntimeBlobStore,
  }
  return storage
}

function selectRuntimeBlobStore(name: BlobStoreName, options?: { mode?: "write" }): BlobStorage
function selectRuntimeBlobStore(name: BlobStoreName, options: { mode: "read" }): ReadonlyBlobStorage
function selectRuntimeBlobStore(name: BlobStoreName, options?: BlobStoreOptions): BlobStorage | ReadonlyBlobStorage
function selectRuntimeBlobStore(name: BlobStoreName, options?: BlobStoreOptions): BlobStorage | ReadonlyBlobStorage {
  const mode = blobStoreMode(options)
  const storage = createRuntimeBlobStorage(name)
  return mode === "read" ? readonlyBlobStorage(storage) : storage
}

export const blob: BlobStorage = /* @__PURE__ */ createRuntimeBlobStorage()
