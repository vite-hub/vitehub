import type { FileSystemAPI, FileSystemTree } from "@webcontainer/api"

import { defineDiagnostics } from "nostics"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { restoreLinksScript, snapshotLinksFile } from "./links.ts"
import type { WebContainerRuntime, WebContainerRuntimeContainer, WebContainerRuntimeProcess } from "./runtime.ts"

export type { FileSystemAPI, FileSystemTree } from "@webcontainer/api"
export { matchesWebContainerRoute } from "./routes.ts"
export type { WebContainerRuntime, WebContainerRuntimeContainer, WebContainerRuntimeProcess } from "./runtime.ts"

/** One step of a boot checklist, in the order a UI shows it. */
export type WebContainerStage =
  | "checking"
  | "unsupported"
  | "booting"
  | "mounting"
  | "installing"
  | "starting"
  | "ready"
  | "error"

export interface WebContainerStep {
  stage: WebContainerStage
  /** `performance.now()` when the stage started. */
  startedAt: number
  /** Milliseconds the stage took. Unset while the stage runs. */
  ms?: number
}

export interface WebContainerStatus {
  /** The latest stage. */
  stage: WebContainerStage
  /** Every stage so far, with its timing. */
  steps: readonly WebContainerStep[]
  /** Set when `stage` is `unsupported` or `error`. */
  error?: Error
}

/** Files to mount, keyed by a relative path such as `server/index.js`. */
export type WebContainerFiles = Record<string, string | Uint8Array | WebContainerSymlink>

/** A symbolic link. `symlink` is the target, relative to the folder of the link. */
export interface WebContainerSymlink {
  symlink: string
}

export interface BootWebContainerOptions {
  /** Files to write into the working directory. */
  files?: WebContainerFiles
  /**
   * A binary snapshot from `container.export()`, `fetchSnapshot()`, or `createNodeModulesSnapshot()` of
   * `@vite-hub/web-container/snapshot`, such as `node_modules` that are already installed. Mounted before `files`.
   * A promise loads while the WebContainer boots.
   */
  snapshot?: Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>
  /**
   * The Cross-Origin-Embedder-Policy of the page.
   * @default "credentialless"
   */
  coep?: "credentialless" | "require-corp"
  /** Folder name of the working directory. */
  workdirName?: string
  /**
   * The port of the server to preview. `run()` passes it to every process as `PORT`, which Nitro's `vite dev` and
   * `node .output/server/index.mjs` listen on. A run with its own `env.PORT` previews that port instead. Servers on
   * other ports, such as the workers that Nitro starts on random ports first, do not become the preview.
   * @default 3000
   */
  port?: number
  /**
   * JavaScript that runs first in every HTML page of the preview, such as a script that reports the page address to
   * the parent page. The preview origin is cross-origin, so this is the only way to run code in its pages.
   */
  previewScript?: string
  /**
   * The runtime that runs the container. Left out, it is StackBlitz's `@webcontainer/api`, which loads when the
   * container boots.
   */
  runtime?: WebContainerRuntime
  /** Called on every status change, from the first check on. */
  onStatus?: (status: WebContainerStatus) => void
}

/** Install with npm or pnpm, run the app's dev or build script, or pass a command line. */
export type WebContainerCommand = keyof typeof commandLines | readonly [string, ...string[]]

export interface WebContainerRunOptions {
  /** Environment variables for this process only. They stay in the browser tab. `PORT` defaults to the `port` of `bootWebContainer()`. */
  env?: Record<string, string>
  /** Working directory, relative to the container root. */
  cwd?: string
  /** Kills the process when aborted. */
  signal?: AbortSignal
  /**
   * Treat the process as the server to preview, as `"dev"` does: the status goes to `starting`, then to `ready` when
   * the server on `PORT` listens, and `previewReady` rejects if the process exits first. Only one preview run may be
   * active.
   */
  preview?: boolean
}

export interface WebContainerRun {
  /** Terminal output of the process and its children. Read it once. Buffers up to 65,536 characters; excess output is dropped until the reader catches up. */
  output: ReadableStream<string>
  /** Resolves with the exit code. */
  exit: Promise<number>
  /**
   * For `dev` runs and runs with `preview: true`: resolves with the preview server when this run's port becomes
   * ready, and rejects if this run exits, the container reports an error, or the container is torn down before
   * readiness. Undefined for other runs.
   */
  readonly previewReady?: Promise<WebContainerPreviewServer>
  /** Resolves with the last 65,536 characters of output after the process exits. */
  text: () => Promise<string>
  /** Writes to the process stdin. */
  write: (input: string) => Promise<void>
  kill: () => void
}

export interface WebContainerPreviewServer {
  url: string
  port: number
}

export interface WebContainerPreview {
  /** The URL of the latest server that became ready. */
  readonly url: string | undefined
  readonly port: number | undefined
  /** Resolves when the server on `port`, or on the `env.PORT` of a run, becomes ready. Rejects on startup failure or teardown before readiness. */
  ready: Promise<WebContainerPreviewServer>
}

export interface ViteHubWebContainer {
  readonly status: WebContainerStatus
  preview: WebContainerPreview
  fs: FileSystemAPI
  /** Only one `dev` or `preview` run may be active. Stop it and await its exit before starting another. */
  run: (command: WebContainerCommand, options?: WebContainerRunOptions) => Promise<WebContainerRun>
  /** Serializes the working directory to a binary snapshot that `bootWebContainer({ snapshot })` mounts. */
  export: (options?: { path?: string, excludes?: string[], includes?: string[] }) => Promise<Uint8Array>
  on(event: "status", listener: (status: WebContainerStatus) => void): () => void
  on(event: "server-ready", listener: (server: WebContainerPreviewServer) => void): () => void
  /** Stops every process and frees the container. Boot a new one afterwards if needed. */
  teardown: () => void
}

export type WebContainerSupport =
  | { supported: true }
  | { supported: false, reason: string }

const webContainerBrowserDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/web-container/diagnostics",
  codes: {
    // Named errors.
    WEB_CONTAINER_UNSUPPORTED: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Call `bootWebContainer()` in a browser page that is cross-origin isolated: list the page in `webContainer.routes` of `vitehub()`, which sends the isolation headers on it in dev, preview, and production.",
    },
  },
})

/** Checks the page, not the browser name: a WebContainer needs a cross-origin isolated page with SharedArrayBuffer. */
export function checkWebContainerSupport(): WebContainerSupport {
  if (Reflect.get(globalThis, "document") === undefined) return { supported: false, reason: "WebContainers run in a browser page, not on the server." }
  if (Reflect.get(globalThis, "crossOriginIsolated") !== true) {
    return {
      supported: false,
      reason: "The page is not cross-origin isolated. Serve it with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: credentialless (see @vite-hub/web-container/vite).",
    }
  }
  if (typeof SharedArrayBuffer === "undefined") return { supported: false, reason: "This browser has no SharedArrayBuffer." }
  return { supported: true }
}

const commandLines = {
  install: ["npm", "install", "--no-audit", "--no-fund", "--no-progress"],
  "pnpm-install": ["pnpm", "install", "--config.node-linker=hoisted", "--network-concurrency=48"],
  dev: ["npm", "run", "dev"],
  build: ["npm", "run", "build"],
} as const

const commandStages: Partial<Record<string, WebContainerStage>> = { install: "installing", "pnpm-install": "installing", dev: "starting" }

/** Turns `{ "server/index.js": "..." }` into the nested tree that WebContainer mounts. */
export function toFileSystemTree(files: WebContainerFiles): FileSystemTree {
  const root: FileSystemTree = {}
  for (const [path, contents] of Object.entries(files)) {
    const segments = path.split("/")
    if (path.startsWith("/") || segments.includes("..")) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path, reason: "invalid" })
    const parts = segments.filter(part => part && part !== ".")
    const name = parts.pop()
    if (!name) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path, reason: "invalid" })
    let tree = root
    for (const part of parts) {
      let node = Object.hasOwn(tree, part) ? tree[part] : undefined
      if (!node) {
        node = { directory: {} }
        Object.defineProperty(tree, part, { value: node, enumerable: true, configurable: true, writable: true })
      }
      if (!("directory" in node)) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ part, path, reason: "through-file" })
      tree = node.directory
    }
    if (Object.hasOwn(tree, name) && "directory" in tree[name]) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ part: name, path, reason: "replaces-directory" })
    Object.defineProperty(tree, name, { value: { file: typeof contents === "object" && "symlink" in contents ? contents : { contents } }, enumerable: true, configurable: true, writable: true })
  }
  return root
}

function createStatusTracker(onStatus?: (status: WebContainerStatus) => void) {
  const listeners = new Set<(status: WebContainerStatus) => void>()
  if (onStatus) listeners.add(onStatus)
  const steps: WebContainerStep[] = []
  let status: WebContainerStatus = { stage: "checking", steps }

  function finishOpenStep() {
    const open = steps.at(-1)
    if (open && open.ms === undefined) open.ms = performance.now() - open.startedAt
  }

  function emit(next: WebContainerStatus) {
    status = next
    for (const listener of listeners) listener(status)
  }

  return {
    get current() { return status },
    listeners,
    enter(stage: WebContainerStage) {
      finishOpenStep()
      steps.push({ stage, startedAt: performance.now() })
      emit({ stage, steps: [...steps] })
    },
    finish(stage: WebContainerStage) {
      const open = steps.at(-1)
      if (open?.stage !== stage || open.ms !== undefined) return
      finishOpenStep()
      emit({ ...status, steps: [...steps] })
    },
    fail(stage: "unsupported" | "error", error: Error) {
      finishOpenStep()
      steps.push({ stage, startedAt: performance.now(), ms: 0 })
      emit({ stage, steps: [...steps], error })
    },
  }
}

const outputLimit = 64 * 1024

type PreviewReadinessResult =
  | { status: "fulfilled", value: WebContainerPreviewServer }
  | { status: "rejected", reason: Error }

function createPreviewReadiness() {
  let result: PreviewReadinessResult | undefined
  let deliver: ((result: PreviewReadinessResult) => void) | undefined
  let ready: Promise<WebContainerPreviewServer> | undefined
  return {
    settle(next: PreviewReadinessResult) {
      if (result) return
      result = next
      deliver?.(next)
    },
    get ready() {
      if (!ready) {
        ready = new Promise<WebContainerPreviewServer>((resolve, reject) => {
          deliver = settled => settled.status === "fulfilled" ? resolve(settled.value) : reject(settled.reason)
          if (result) deliver(result)
        })
        void ready.catch(() => undefined)
      }
      return ready
    },
  }
}

function wrapProcess(spawned: WebContainerRuntimeProcess, signal?: AbortSignal): WebContainerRun {
  let captured = ""
  let outputCancelled = false
  let outputController!: ReadableStreamDefaultController<string>
  const output = new ReadableStream<string>({
    start(controller) { outputController = controller },
    cancel() { outputCancelled = true },
  }, { highWaterMark: outputLimit, size: chunk => chunk.length })
  const collected = spawned.output.pipeTo(new WritableStream<string>({
    write(chunk) {
      captured += chunk
      if (captured.length >= outputLimit + 1024) captured = captured.slice(-outputLimit)
      const available = outputController.desiredSize ?? 0
      if (!outputCancelled && available > 0 && chunk.length > 0) outputController.enqueue(chunk.slice(0, available))
    },
    close() { if (!outputCancelled) outputController.close() },
    abort(error) { if (!outputCancelled) outputController.error(error) },
  })).catch(() => {})
  const kill = () => spawned.kill()
  signal?.addEventListener("abort", kill, { once: true })
  if (signal?.aborted) kill()
  const exit = spawned.exit.finally(() => signal?.removeEventListener("abort", kill))
  return {
    output,
    exit,
    kill,
    async text() {
      await exit
      await collected
      return captured.slice(-outputLimit)
    },
    async write(input) {
      const writer = spawned.input.getWriter()
      try { await writer.write(input) }
      finally { writer.releaseLock() }
    },
  }
}

async function restoreSnapshotLinks(container: WebContainerRuntimeContainer): Promise<void> {
  const listed = await container.fs.readFile(`node_modules/${snapshotLinksFile}`, "utf8").then(() => true, () => false)
  if (!listed) return
  const script = "node_modules/.vitehub-restore-links.cjs"
  await container.fs.writeFile(script, restoreLinksScript)
  const process = await container.spawn("node", [script])
  const code = await process.exit
  if (code !== 0) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_LINKS_FAILED({ code })
}

interface SnapshotCache {
  match: (url: string) => Promise<Response | undefined>
  put: (url: string, response: Response) => Promise<void>
  keys: () => Promise<readonly Request[]>
  delete: (request: Request) => Promise<boolean>
}

function isCacheStorage(value: unknown): value is { open: (name: string) => Promise<SnapshotCache> } {
  return typeof value === "object" && value !== null && "open" in value && typeof value.open === "function"
}

/**
 * Reads a tar or tar.gz archive, such as the built output of a Node server, into files for `bootWebContainer({ files })`.
 * Symlinks stay symlinks. Directories are left out, because files create them. Throws `WEB_CONTAINER_FILE_PATH_INVALID`
 * for an entry with an absolute path or `..`, and for a link that points outside the archive.
 */
export async function unpackArchive(data: Response | ArrayBuffer | Uint8Array): Promise<WebContainerFiles> {
  const { readArchive } = await import("./archive.ts")
  return await readArchive(data)
}

export interface FetchSnapshotOptions {
  /**
   * A Cache Storage name. Parts found there are not downloaded again, so later boots work from the cache. Give each
   * snapshot version its own URLs, such as names with a content hash. After the whole snapshot inflates and matches
   * `sha256`, its parts go into the cache. Parts of other URLs are deleted only after every part is stored, so a
   * failed write keeps the previous version. A failed load keeps the cache as it was.
   */
  cache?: string
  /** The SHA-256 of the joined parts, in hex. A snapshot that differs is rejected, and none of its parts is cached. */
  sha256?: string
}

/**
 * Downloads the parts that `packSnapshot()` of `@vite-hub/web-container/snapshot` wrote, joins them in order, and
 * inflates the gzip stream. Pass the result, or the promise, to `bootWebContainer({ snapshot })`.
 */
export async function fetchSnapshot(urls: readonly string[], options: FetchSnapshotOptions = {}): Promise<Uint8Array> {
  const { cache: cacheName, sha256 } = options
  const cache = cacheName ? await openSnapshotCache(cacheName).catch(() => undefined) : undefined
  const controller = new AbortController()
  const parts = await Promise.all(urls.map(async (url) => {
    const cached = cache && await readCachedPart(cache, url).catch(() => undefined)
    if (cached) return { url, blob: cached, downloaded: false }
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_PART_FAILED({ status: response.status, url })
    return { url, blob: await response.blob(), downloaded: true }
  })).catch((cause: unknown) => {
    controller.abort()
    throw cause
  })
  let data: Uint8Array
  try {
    data = await inflateSnapshot(parts.map(part => part.blob), urls[0]!, sha256)
  }
  catch (cause) {
    const cacheHits = parts.filter(part => !part.downloaded)
    if (cache && cacheName && cacheHits.length) {
      await withSnapshotCacheLock(cacheName, async () => {
        const current = await Promise.all(urls.map(url => readCachedPart(cache, url)))
        if (current.every(part => part !== undefined) && await inflateSnapshot(current, urls[0]!, sha256).catch(() => undefined)) return
        await Promise.all(cacheHits.map(async part => await cache.delete(new Request(part.url)).catch(() => false)))
      })
    }
    if (webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_DAMAGED.is(cause)) throw cause
    throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_DAMAGED({ cause, detail: cause instanceof Error ? cause.message : String(cause), url: urls[0]! })
  }
  if (cache && cacheName) await replaceCachedPartsAfterLoad(cacheName, cache, parts)
  return data
}

async function inflateBuffer(buffer: ArrayBuffer): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buffer))
      controller.close()
    },
  })
  return new Uint8Array(await new Response(stream.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
}

async function inflateSnapshot(parts: Blob[], url: string, sha256?: string): Promise<Uint8Array> {
  const joined = new Blob(parts)
  if (!sha256) {
    return new Uint8Array(await new Response(joined.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
  }
  const buffer = await joined.arrayBuffer()
  const [digestResult, inflatedResult] = await Promise.allSettled([
    crypto.subtle.digest("SHA-256", buffer),
    inflateBuffer(buffer),
  ])
  if (digestResult.status === "rejected") throw digestResult.reason
  const digest = new Uint8Array(digestResult.value)
  const hex = [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("")
  if (hex !== sha256.toLowerCase()) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_DAMAGED({ detail: `The snapshot has SHA-256 ${hex}, not ${sha256}.`, url })
  if (inflatedResult.status === "rejected") throw inflatedResult.reason
  return inflatedResult.value
}

async function openSnapshotCache(name: string): Promise<SnapshotCache | undefined> {
  const storage: unknown = Reflect.get(globalThis, "caches")
  return isCacheStorage(storage) ? storage.open(name) : undefined
}

async function readCachedPart(cache: SnapshotCache, url: string): Promise<Blob | undefined> {
  return await (await cache.match(url))?.blob()
}

async function hasCachedPart(cache: SnapshotCache, url: string): Promise<boolean> {
  try {
    return await cache.match(url) !== undefined
  }
  catch {
    return false
  }
}

async function readCacheKeys(cache: SnapshotCache): Promise<readonly Request[] | undefined> {
  try {
    return await cache.keys()
  }
  catch {
    return undefined
  }
}

async function replaceCachedPartsAfterLoad(name: string, cache: SnapshotCache, parts: ReadonlyArray<{ url: string, blob: Blob, downloaded: boolean }>): Promise<void> {
  await withSnapshotCacheLock(name, async () => {
    const normalized = parts.map(part => ({ ...part, requestUrl: new Request(part.url).url }))
    const keep = new Set(normalized.map(part => part.requestUrl))
    const hasCacheHit = normalized.some(part => !part.downloaded)
    const existingKeys = hasCacheHit ? await readCacheKeys(cache) : undefined
    const existingUrls = existingKeys ? new Set(existingKeys.map(request => request.url)) : undefined
    if (existingUrls && normalized.every(part => !part.downloaded && existingUrls.has(part.requestUrl))) {
      const stale = existingKeys!.filter(request => !keep.has(request.url))
      if (stale.length) await Promise.all(stale.map(async request => await cache.delete(request).catch(() => false)))
      return
    }
    const candidates = await Promise.all(normalized.map(async (part) => {
      if (!part.downloaded && (existingUrls ? existingUrls.has(part.requestUrl) : await hasCachedPart(cache, part.url))) return undefined
      return part
    }))
    const toStore = candidates.filter((part): part is (typeof normalized)[number] => part !== undefined)
    let stored = true
    let wrote = false
    if (toStore.length) {
      await Promise.all(toStore.map(async (part) => {
        try {
          await cache.put(part.url, new Response(part.blob))
          wrote = true
        }
        catch {
          stored = false
        }
      }))
    }
    if (!stored) return
    const keys = wrote || !existingKeys ? await cache.keys() : existingKeys
    const stale = keys.filter(request => !keep.has(request.url))
    await Promise.all(stale.map(async request => await cache.delete(request).catch(() => false)))
  })
}

async function withSnapshotCacheLock(name: string, update: () => Promise<void>): Promise<void> {
  const navigator: unknown = Reflect.get(globalThis, "navigator")
  const locks: unknown = typeof navigator === "object" && navigator !== null ? Reflect.get(navigator, "locks") : undefined
  await (isLockManager(locks) ? locks.request(`vitehub-web-container-snapshot:${name}`, update) : update()).catch(() => {})
}

function isLockManager(value: unknown): value is { request: (name: string, callback: () => Promise<void>) => Promise<void> } {
  return typeof value === "object" && value !== null && "request" in value && typeof value.request === "function"
}

const stackBlitzRuntime: WebContainerRuntime = {
  async boot(options) {
    const { WebContainer } = await import("@webcontainer/api")
    const container = await WebContainer.boot(options)
    return {
      fs: container.fs,
      mount: async tree => await container.mount(tree),
      mountSnapshot: async snapshot => await container.mount(snapshot),
      setPreviewScript: async script => await container.setPreviewScript(script),
      spawn: async (...args) => await container.spawn(...args),
      export: async (path, exportOptions) => await container.export(path, { ...exportOptions, format: "binary" }),
      onServerReady: listener => container.on("server-ready", listener),
      onError: listener => container.on("error", listener),
      teardown: () => container.teardown(),
    }
  },
}

/**
 * Boots a WebContainer in this browser tab and mounts an app into it.
 *
 * Only one WebContainer can run per page. Call `teardown()` before you boot another.
 */
export async function bootWebContainer(options: BootWebContainerOptions = {}): Promise<ViteHubWebContainer> {
  const status = createStatusTracker(options.onStatus)
  status.enter("checking")
  const support = checkWebContainerSupport()
  if (!support.supported) {
    const error = webContainerBrowserDiagnostics.WEB_CONTAINER_UNSUPPORTED({ reason: support.reason })
    status.fail("unsupported", error)
    throw error
  }

  let booted: WebContainerRuntimeContainer | undefined
  try {
    status.enter("booting")
    const loading = Promise.allSettled([options.snapshot])
    booted = await (options.runtime ?? stackBlitzRuntime).boot({ coep: options.coep ?? "credentialless", workdirName: options.workdirName })
    if (options.previewScript) await booted.setPreviewScript(options.previewScript)
    if (options.snapshot || options.files) {
      status.enter("mounting")
      const [loaded] = await loading
      if (loaded.status === "rejected") throw loaded.reason
      if (loaded.value) {
        await booted.mountSnapshot(loaded.value)
        await restoreSnapshotLinks(booted)
      }
      if (options.files) await booted.mount(toFileSystemTree(options.files))
    }
    status.finish(status.current.stage)
  }
  catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause))
    booted?.teardown()
    status.fail("error", error)
    throw error
  }
  const container = booted

  let server: WebContainerPreviewServer | undefined
  const readiness = createPreviewReadiness()
  let serverReadyCount = 0
  let devRunning = false
  let activeDevRun: { port: number, readiness: ReturnType<typeof createPreviewReadiness> } | undefined
  function rejectPendingReady(error: Error) {
    readiness.settle({ status: "rejected", reason: error })
  }
  function fail(error: Error) {
    rejectPendingReady(error)
    status.fail("error", error)
  }
  const defaultPort = String(options.port ?? 3000)
  const previewPorts = new Map<number, number>()
  container.onServerReady((port, url) => {
    if (activeDevRun ? activeDevRun.port !== port : !previewPorts.has(port)) return
    serverReadyCount++
    server = { port, url }
    readiness.settle({ status: "fulfilled", value: server })
    activeDevRun?.readiness.settle({ status: "fulfilled", value: server })
    if (status.current.stage === "starting") status.enter("ready")
  })
  container.onError(({ message }) => {
    const error = new Error(message)
    activeDevRun?.readiness.settle({ status: "rejected", reason: error })
    fail(error)
  })

  return {
    get status() { return status.current },
    preview: {
      get url() { return server?.url },
      get port() { return server?.port },
      get ready() { return readiness.ready },
    },
    fs: container.fs,
    async run(command, runOptions = {}) {
      const [file, ...args] = typeof command === "string" ? commandLines[command] : command
      const stage = runOptions.preview ? "starting" : typeof command === "string" ? commandStages[command] : undefined
      if (stage === "starting") {
        if (devRunning) throw webContainerErrorDiagnostics.WEB_CONTAINER_DEV_RUNNING()
        devRunning = true
      }
      const readyCountAtStart = serverReadyCount
      const env = { PORT: defaultPort, NODE_OPTIONS: "--disable-warning=ExperimentalWarning", ...runOptions.env }
      const previewPort = Number(env.PORT)
      const devEntry = stage === "starting" ? { port: previewPort, readiness: createPreviewReadiness() } : undefined
      if (devEntry) activeDevRun = devEntry
      if (stage) status.enter(stage)
      previewPorts.set(previewPort, (previewPorts.get(previewPort) ?? 0) + 1)
      function releasePreviewPort() {
        const remaining = previewPorts.get(previewPort)! - 1
        if (remaining) previewPorts.set(previewPort, remaining)
        else previewPorts.delete(previewPort)
      }
      let spawned: WebContainerRuntimeProcess
      try {
        spawned = await container.spawn(file, args, { cwd: runOptions.cwd, env })
      }
      catch (cause) {
        releasePreviewPort()
        const error = cause instanceof Error ? cause : new Error(String(cause))
        if (devEntry) {
          devRunning = false
          if (activeDevRun === devEntry) activeDevRun = undefined
        }
        if (stage) fail(error)
        throw error
      }
      const run = wrapProcess(spawned, runOptions.signal)
      void run.exit.then(releasePreviewPort, releasePreviewPort)
      if (stage === "installing") {
        void run.exit.then(async (code) => {
          if (code === 0) return status.finish("installing")
          fail(new Error(`${file} install exited with code ${code}.\n${(await run.text()).slice(-2000)}`))
        }, (cause: unknown) => fail(cause instanceof Error ? cause : new Error(String(cause))))
      }
      if (devEntry) {
        Object.defineProperty(run, "previewReady", {
          configurable: true,
          enumerable: true,
          get: () => devEntry.readiness.ready,
        })
        void run.exit.then((code) => {
          devRunning = false
          if (activeDevRun === devEntry) activeDevRun = undefined
          const error = new Error(`The ${command === "dev" ? "dev " : ""}server exited with code ${code} before it was ready.`)
          devEntry.readiness.settle({ status: "rejected", reason: error })
          if (serverReadyCount === readyCountAtStart) fail(error)
        }, (cause: unknown) => {
          devRunning = false
          if (activeDevRun === devEntry) activeDevRun = undefined
          const message = cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string"
            ? cause.message
            : String(cause)
          const error = new Error(message, { cause })
          devEntry.readiness.settle({ status: "rejected", reason: error })
          fail(error)
        })
      }
      return run
    },
    export(exportOptions = {}) {
      const { path = ".", ...rest } = exportOptions
      return container.export(path, rest)
    },
    on(...args:
      | [event: "status", listener: (status: WebContainerStatus) => void]
      | [event: "server-ready", listener: (server: WebContainerPreviewServer) => void]
    ) {
      if (args[0] === "server-ready") {
        const listener = args[1]
        return container.onServerReady((port, url) => listener({ port, url }))
      }
      const listener = args[1]
      status.listeners.add(listener)
      return () => status.listeners.delete(listener)
    },
    teardown() {
      const error = new Error("The WebContainer was torn down before the preview was ready.")
      activeDevRun?.readiness.settle({ status: "rejected", reason: error })
      activeDevRun = undefined
      rejectPendingReady(error)
      status.listeners.clear()
      container.teardown()
    },
  }
}
