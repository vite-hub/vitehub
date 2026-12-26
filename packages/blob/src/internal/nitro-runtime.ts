import { resolve } from "pathe"

import { computePackageDir, createImportPath, resolveRuntimeModule as resolveRuntimeFromPkg } from "@vite-hub/internal/build/paths"

import { filesSdkDriverPeers } from "./files-sdk-peers.ts"
import { isKeylessStore } from "./keyless-store.ts"

import type { CloudflareR2Jurisdiction, ResolvedBlobModuleOptions, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"
import type { VercelFunctionRuntimePackage } from "@vite-hub/internal/build/vercel-runtime-packages"

export const blobPackageName = "@vite-hub/blob"
const packageDir = computePackageDir(import.meta.url)
const resolveRuntimeModule = (modulePath: string) => resolveRuntimeFromPkg(packageDir, modulePath)

type BlobProvider = "cloudflare" | "vercel"

const driverModules = {
  azure: "drivers/azure",
  cloudflare: "drivers/cloudflare",
  fs: "drivers/fs",
  gcs: "drivers/gcs",
  minio: "drivers/minio",
  "netlify-blobs": "drivers/netlify-blobs",
  s3: "drivers/s3",
  vercel: "drivers/vercel-bundled",
} satisfies Record<NonNullable<ResolvedBlobModuleOptions["store"]>["driver"], string>

function getDriverModule(driver: NonNullable<ResolvedBlobModuleOptions["store"]>["driver"], provider?: BlobProvider, nativeCloudflareR2 = false) {
  if (driver === "cloudflare" && provider === "cloudflare" && nativeCloudflareR2) return "drivers/cloudflare-native"
  return driverModules[driver]
}

function getRuntimeBlobStoreResolver(driver: string | undefined) {
  switch (driver) {
    case "minio":
      return "resolveRuntimeMinioBlobStore"
    case "vercel":
      return "resolveRuntimeVercelBlobStore"
    default:
      return undefined
  }
}

function isCloudflareR2StoreWithBucket(store: ResolvedBlobModuleOptions["store"]): store is ResolvedCloudflareR2BlobStoreConfig & { bucketName: string } {
  return store.driver === "cloudflare" && Boolean(store.bucketName)
}

type CloudflareR2Binding = {
  binding: string
  bucket_name: string
  jurisdiction?: CloudflareR2Jurisdiction
}

/** The Worker `images` binding. ViteHub adds it only for an explicit `cloudflare-images` transformer, because Cloudflare bills transformations. */
export function cloudflareImagesBinding(config: false | ResolvedBlobModuleOptions | undefined): { binding: string } | undefined {
  if (!config || !config.images || config.images.transformer !== "cloudflare-images") return undefined
  return { binding: config.images.binding ?? "IMAGES" }
}

export function createCloudflareR2Bindings(config: false | ResolvedBlobModuleOptions | undefined): CloudflareR2Binding[] | undefined {
  if (!config) {
    return undefined
  }

  const bindingsByBinding = new Map<string, CloudflareR2Binding>()
  for (const store of Object.values(config.stores || { default: config.store })) {
    if (!isCloudflareR2StoreWithBucket(store) || bindingsByBinding.has(store.binding)) {
      continue
    }
    bindingsByBinding.set(store.binding, {
      binding: store.binding,
      bucket_name: store.bucketName,
      ...(store.jurisdiction ? { jurisdiction: store.jurisdiction } : {}),
    })
  }
  const bindings = [...bindingsByBinding.values()]

  return bindings.length > 0 ? bindings : undefined
}

export function renderBlobRuntimeModule(file: string, blobConfig: false | ResolvedBlobModuleOptions, provider?: BlobProvider) {
  const stores = blobConfig ? Object.values(blobConfig.stores || { default: blobConfig.store }) : []
  const secrets = stores.some(store => store.secretEnv)
  const nativeCloudflareR2 = stores
    .filter(store => store.driver === "cloudflare")
    .every(store => isCloudflareR2StoreWithBucket(store) && !store.remote)
  const localFallback = stores.some(store => store.driver === "cloudflare" && store.localFallback)
  const selectedDriverModules = [...new Set([
    ...stores.map(store => getDriverModule(store.driver, provider, nativeCloudflareR2)),
    ...(localFallback ? [driverModules.fs] : []),
  ])]
  const driverImports = Object.fromEntries(selectedDriverModules.map((driverModule, index) => [driverModule, `createDriver${index}`]))
  const imports = [
    `import { ensureBlob } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("index")))}`,
    `import { ${secrets ? "blobRuntimeEnv, " : ""}setBlobRuntimeConfig, setBlobRuntimeStorage, setNamedBlobRuntimeStorage } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("runtime/state")))}`,
  ]
  if (selectedDriverModules.length > 0) {
    imports.push(`import { configuredBlobCapabilities } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("runtime/storage")))}`)
    imports.push(`import { checkBlobDriverHealth, checkBlobStorageHealth, createBlobStorage, createLazyBlobMedia, handleBlobMultipartUpload, handleBlobUpload, blobStoreMode, readonlyBlobStorage, registerBlobStorageHealthCheck } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("storage")))}`)
    imports.push(`import { blobStoreResult, unknownBlobStoreError } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("errors")))}`)
  }
  for (const driverModule of selectedDriverModules) {
    const driverImport = driverImports[driverModule]
    imports.push(`import { createDriver as ${driverImport} } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule(driverModule)))}`)
  }
  if (localFallback) {
    imports.push(`import { getCloudflareDevFallback } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("drivers/cloudflare-native")))}`)
  }
  const runtimeStoreResolvers = [...new Set([
    ...stores.map(store => getRuntimeBlobStoreResolver(store.driver)).filter(Boolean),
    ...(secrets ? ["resolveRuntimeBlobSecrets"] : []),
  ])]
  if (runtimeStoreResolvers.length > 0) {
    imports.push(`import { ${runtimeStoreResolvers.join(", ")} } from ${JSON.stringify(createImportPath(file, resolveRuntimeModule("config")))}`)
  }

  const createDriverCases = Object.keys(driverModules).map((driver) => {
    const driverModule = getDriverModule(driver as keyof typeof driverModules, provider, nativeCloudflareR2)
    const driverImport = driverImports[driverModule]
    if (!driverImport) return undefined
    const runtimeStoreResolver = getRuntimeBlobStoreResolver(driver)
    const store = secrets ? "resolveRuntimeBlobSecrets(store, blobRuntimeEnv())" : "store"
    const storeExpression = runtimeStoreResolver ? `${runtimeStoreResolver}(${store}, process.env)` : store
    if (driver === "cloudflare" && localFallback) {
      return [
        `    case ${JSON.stringify(driver)}: {`,
        "      const local = getCloudflareDevFallback(store)",
        `      return local ? { ...${driverImports[driverModules.fs]}(local), name: store.driver } : ${driverImport}(${storeExpression})`,
        "    }",
      ].join("\n")
    }
    return `    case ${JSON.stringify(driver)}: return ${driverImport}(${storeExpression})`
  }).filter(Boolean)

  return [
    ...imports,
    "",
    `export const blobConfig = ${JSON.stringify(blobConfig, null, 2)}`,
    "setBlobRuntimeConfig(blobConfig)",
    ...(blobConfig
      ? [
          "function joinServedBlobUrl(...parts) {",
          "  const [first, ...rest] = parts.filter(Boolean)",
          "  if (!first) return \"\"",
          "  const base = first.replace(/\\/+$/, \"\")",
          "  const path = rest.map(part => part.replace(/^\\/+|\\/+$/g, \"\")).filter(Boolean).join(\"/\")",
          "  if (!base) return path ? `/${path}` : \"/\"",
          "  return path ? `${base}/${path}` : base",
          "}",
          "function encodeServedBlobPath(pathname) {",
          "  return pathname.split('/').map(segment => encodeURIComponent(segment)).join('/')",
          "}",
          "",
          "function servedBlobUrl(name, pathname) {",
          "  const serve = blobConfig?.serve",
          "  if (!serve || serve.store !== name) return undefined",
          "  return joinServedBlobUrl(serve.publicBaseUrl || \"/\", serve.route, encodeServedBlobPath(pathname))",
          "}",
          "",
          "function withServedBlobUrl(name, object) {",
          "  const url = servedBlobUrl(name, object.pathname)",
          "  return url ? { ...object, url } : object",
          "}",
          "",
          "async function mapBlobResult(run, map) {",
          "  const [error, value] = await run()",
          "  return error ? [error, undefined] : [undefined, map(value)]",
          "}",
          "",
          "function withServedMultipartUrl(name, upload) {",
          "  return {",
          "    ...upload,",
          "    complete: (parts, options) => mapBlobResult(() => upload.complete(parts, options), object => withServedBlobUrl(name, object)),",
          "  }",
          "}",
          "",
          "const blobStorages = new Map()",
          "",
          "function createBlobDriver(store) {",
          "  switch (store.driver) {",
          ...createDriverCases,
          "  }",
          "}",
          "",
          "function resolveBlobStoreConfig(name) {",
          "  const stores = blobConfig.stores || { default: blobConfig.store }",
          "  if (!Object.prototype.hasOwnProperty.call(stores, name)) throw unknownBlobStoreError(name, stores)",
          "  const store = stores[name]",
          "  if (!store) throw unknownBlobStoreError(name, stores)",
          "  return store",
          "}",
          "",
          "function selectGeneratedBlobStore(name, options, createStorage) {",
          "  const mode = blobStoreMode(options)",
          "  const storage = createStorage(name)",
          "  return mode === \"read\" ? readonlyBlobStorage(storage) : storage",
          "}",
          "",
          "function createGeneratedBlobStorage(name = \"default\") {",
          "  const existing = blobStorages.get(name)",
          "  if (existing) return existing",
          "  const driver = createBlobDriver(resolveBlobStoreConfig(name))",
          "  const storage = createBlobStorage(driver, name, { images: blobConfig.images, url: pathname => servedBlobUrl(name, pathname) })",
          "  const withUrl = object => withServedBlobUrl(name, object)",
          "  const withMultipart = upload => withServedMultipartUrl(name, upload)",
          "  const runtimeStorage = {",
          "    ...storage,",
          "    get capabilities() { return storage.capabilities },",
          "    copy: (from, to, options) => mapBlobResult(() => storage.copy(from, to, options), withUrl),",
          "    createMultipartUpload: (pathname, options) => mapBlobResult(() => storage.createMultipartUpload(pathname, options), withMultipart),",
          "    handleMultipartUpload: (event, options) => handleBlobMultipartUpload(runtimeStorage, event, options, name),",
          "    handleUpload: (event, options) => handleBlobUpload(runtimeStorage, event, options, name),",
          "    resumeMultipartUpload: (pathname, uploadId) => mapBlobResult(() => storage.resumeMultipartUpload(pathname, uploadId), withMultipart),",
          "    head: pathname => mapBlobResult(() => storage.head(pathname), object => object && withUrl(object)),",
          "    list: options => mapBlobResult(() => storage.list(options), result => ({ ...result, items: result.items.map(withUrl) })),",
          "    put: (pathname, body, options) => mapBlobResult(() => storage.put(pathname, body, options), withUrl),",
          "    store: (storeName, options) => selectGeneratedBlobStore(storeName, options, createGeneratedBlobStorage),",
          "  }",
          "  registerBlobStorageHealthCheck(runtimeStorage, () => checkBlobDriverHealth(driver))",
          "  blobStorages.set(name, runtimeStorage)",
          "  return runtimeStorage",
          "}",
          "",
          "async function resolveGeneratedBlobStorage(name, operation) {",
          "  resolveBlobStoreConfig(name)",
          "  return blobStoreResult(operation, name, async () => createGeneratedBlobStorage(name))",
          "}",
          "",
          "function createLazyGeneratedBlobStorage(name) {",
          "  const forward = (method, operation = method) => async (...args) => {",
          "    const [error, target] = await resolveGeneratedBlobStorage(name, operation)",
          "    return error ? [error, undefined] : target[method](...args)",
          "  }",
          "  const storage = {",
          "    get capabilities() { return blobStorages.get(name)?.capabilities ?? configuredBlobCapabilities(name) },",
          "    media: createLazyBlobMedia(() => resolveGeneratedBlobStorage(name, \"media\")),",
          "    copy: forward(\"copy\"),",
          "    createMultipartUpload: forward(\"createMultipartUpload\", \"multipart\"),",
          "    handleMultipartUpload: forward(\"handleMultipartUpload\", \"multipart\"),",
          "    handleUpload: forward(\"handleUpload\", \"upload\"),",
          "    resumeMultipartUpload: forward(\"resumeMultipartUpload\", \"multipart\"),",
          "    delete: forward(\"delete\"),",
          "    get: forward(\"get\"),",
          "    head: forward(\"head\"),",
          "    list: forward(\"list\"),",
          "    put: forward(\"put\"),",
          "    sign: forward(\"sign\"),",
          "    async serve(request, pathname, options) { const [error, target] = await resolveGeneratedBlobStorage(name, \"serve\"); if (error) throw error; return target.serve(request, pathname, options) },",
          "    stream: forward(\"stream\", \"get\"),",
          "    url: forward(\"url\", \"get\"),",
          "    store: (storeName, options) => selectGeneratedBlobStore(storeName, options, createLazyGeneratedBlobStorage),",
          "  }",
          "  registerBlobStorageHealthCheck(storage, () => checkBlobStorageHealth(createGeneratedBlobStorage(name)))",
          "  return storage",
          "}",
          "",
          "export const blob = createLazyGeneratedBlobStorage(\"default\")",
          "setBlobRuntimeStorage(blob)",
          "for (const name of Object.keys(blobConfig.stores || { default: blobConfig.store })) {",
          "  if (name !== \"default\") setNamedBlobRuntimeStorage(name, createLazyGeneratedBlobStorage(name))",
          "}",
        ]
      : [
          "export const blob = undefined",
          "setBlobRuntimeStorage(undefined)",
        ]),
    "export { ensureBlob }",
    "",
  ].join("\n")
}

/**
 * Lists the packages that a sibling Vercel function needs to run this Blob runtime module.
 * Queue, Database, and Workflow still bundle their own host functions and copy these packages into them.
 */
export function getBlobVercelRuntimePackages(blobConfig: ResolvedBlobModuleOptions): VercelFunctionRuntimePackage[] {
  const filesSdkPeers = new Set(Object.values(blobConfig.stores || { default: blobConfig.store }).flatMap(store => isKeylessStore(store) ? [] : filesSdkDriverPeers[store.driver] ?? []))
  return [blobPackageName, ...filesSdkPeers].map(name => ({
    name,
    resolveFrom: resolve(packageDir, filesSdkPeers.has(name) ? "node_modules/files-sdk/package.json" : "package.json"),
  }))
}
