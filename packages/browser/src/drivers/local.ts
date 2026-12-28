import { spawn } from "node:child_process"
import { existsSync, readdirSync, rmSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"

import { isPlainObject } from "@vite-hub/internal/object"
import { getViteHubErrorShape, parseDuration } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { localBrowserCapabilities } from "../internal/capabilities.ts"
import { attachManagedCDP } from "../internal/connections.ts"
import { startEgressProxy } from "../internal/egress-proxy.ts"
import { confirmLocalExtensions } from "../internal/local-extensions.ts"
import { cdpCommand, connectTrackedCDP, isContextMissingError, leaseManagedPage } from "../internal/managed-cdp.ts"
import { browserProviderError } from "../errors.ts"

import type { CDPClient } from "../controllers/cdp.ts"
import type { BrowserControllerLease, BrowserDriver, BrowserExtensions } from "../types.ts"
import type { CDPBrowserConnection } from "../internal/connections.ts"
import type { EgressProxy, EgressProxyOptions } from "../internal/egress-proxy.ts"
import type { ChildProcess } from "node:child_process"
import { browserErrorDiagnostics } from "../error-diagnostics.ts"

export interface LocalBrowserOptions {
  args?: string[]
  env?: Record<string, string | undefined>
  /** The Chromium binary. Without it, the session finds one with `findChromiumExecutable()` when it opens. */
  executablePath?: string
  /**
   * Runs Chromium in its own sandbox. Defaults to `true`. Set `false` on a trusted host that blocks the sandbox, such as
   * Ubuntu 23.10+ without unprivileged user namespaces. A root process always runs without it, because Chromium refuses it.
   */
  sandbox?: boolean
  /** How long Chromium may take to start, such as `"30s"`. Default `"15s"`. */
  startupTimeout?: Duration
}

export interface LocalBrowserPoolOptions {
  idleMs?: number
  pooled?: boolean
}

type Platform = "darwin" | "linux" | "win32"

const DEFAULT_POOL_IDLE_MS = 30_000

const playwrightBinaries = {
  darwin: [
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
  ],
  linux: [
    "chrome-linux/headless_shell",
    "chrome-linux/chrome",
  ],
  win32: [
    "chrome-win/chrome.exe",
  ],
}

function playwrightPaths(platform: Platform, arch: string): string[] {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return [
      `chrome-headless-shell-mac-${arch}/chrome-headless-shell`,
      `chrome-mac-${arch}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      ...(arch === "arm64" ? ["chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium"] : playwrightBinaries.darwin),
    ]
  }
  if (platform === "linux" && (arch === "arm64" || arch === "x64")) {
    const suffix = arch === "arm64" ? "-arm64" : "64"
    return [
      `chrome-headless-shell-linux${suffix}/chrome-headless-shell`,
      `chrome-linux${suffix}/chrome`,
      ...playwrightBinaries.linux,
    ]
  }
  if (platform === "win32") return ["chrome-headless-shell-win64/chrome-headless-shell.exe", "chrome-win64/chrome.exe", ...playwrightBinaries.win32]
  return playwrightBinaries[platform]
}

const systemBinaries: Record<Platform, string[]> = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ],
  linux: [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/snap/bin/chromium",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
}

function playwrightCache(env: Record<string, string | undefined>, platform: Platform): string {
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0") return env.PLAYWRIGHT_BROWSERS_PATH
  if (platform === "darwin") return join(homedir(), "Library", "Caches", "ms-playwright")
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
  return join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright")
}

const headlessShell = /headless[-_]shell/
const legacySnapshotRevision = 100_000
const MAX_CHROMIUM_CACHE_ENTRIES = 64
const chromiumExecutableCache = new Map<string, string>()

function playwrightExecutable(cache: string, platform: Platform, full: boolean): string | undefined {
  let entries: string[]
  try {
    entries = readdirSync(cache)
  }
  catch {
    return undefined
  }
  const revision = (name: string) => {
    const value = Number(name.slice(name.lastIndexOf("-") + 1)) || 0
    return value < legacySnapshotRevision ? value : 0
  }
  const installs = entries
    .filter(name => /^chromium(?:_headless_shell)?-\d+$/.test(name) && !(full && headlessShell.test(name)))
    .sort((left, right) => revision(right) - revision(left) || (left.includes("headless") ? -1 : 1))
  const binaries = playwrightPaths(platform, process.arch).filter(binary => !(full && headlessShell.test(binary)))
  for (const install of installs) {
    if (!existsSync(join(cache, install, "INSTALLATION_COMPLETE"))) continue
    for (const binary of binaries) {
      const path = join(cache, install, binary)
      if (existsSync(path)) return path
    }
  }
  return undefined
}

export interface FindChromiumOptions {
  /** Prefers full Chromium and Chrome for Testing for an extension session. */
  extensions?: boolean
}

/**
 * Finds a Chromium for `localBrowser()`: `BROWSER_EXECUTABLE_PATH`, then the newest Chromium that Playwright installed,
 * then Chrome or Chromium in the usual system paths. Returns `undefined` when there is none.
 */
export function findChromiumExecutable(env: Record<string, string | undefined> = process.env, options: FindChromiumOptions = {}): string | undefined {
  const configured = env.BROWSER_EXECUTABLE_PATH?.trim()
  if (configured) return configured
  const platform: Platform = process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux"
  const full = options.extensions === true
  const cache = playwrightCache(env, platform)
  const cacheKey = `${platform}\0${process.arch}\0${cache}\0${full ? "1" : "0"}`
  const cached = chromiumExecutableCache.get(cacheKey)
  if (cached !== undefined) return cached
  const system = systemBinaries[platform]
  const candidates = full && platform === "darwin" ? [...system].reverse() : system
  const found = playwrightExecutable(cache, platform, full) ?? candidates.find(path => existsSync(path))
  if (found !== undefined) {
    if (chromiumExecutableCache.size >= MAX_CHROMIUM_CACHE_ENTRIES) chromiumExecutableCache.clear()
    chromiumExecutableCache.set(cacheKey, found)
  }
  return found
}

function extensionPaths(extensions: BrowserExtensions | undefined): string[] {
  const paths = extensions?.paths.map(path => resolve(path)) ?? []
  for (const path of paths) {
    if (path.includes(",")) {
      throw browserErrorDiagnostics.BROWSER_EXTENSIONS_INVALID({ reason: `Chromium cannot load the extension folder ${JSON.stringify(path)} because its path has a comma.` })
    }
    if (!existsSync(join(path, "manifest.json"))) {
      throw browserErrorDiagnostics.BROWSER_EXTENSIONS_INVALID({ reason: `No \`manifest.json\` exists in the extension folder ${JSON.stringify(path)}.` })
    }
  }
  return paths
}

function resolveExecutable(options: LocalBrowserOptions, extensions: boolean): string {
  const env = { ...process.env, ...options.env }
  const executablePath = options.executablePath ?? findChromiumExecutable(env, { extensions }) ?? findChromiumExecutable(env)
  if (!executablePath) {
    throw browserErrorDiagnostics.BROWSER_CHROMIUM_NOT_FOUND({ message: "[vitehub:browser] Browser found no Chromium on this host. BROWSER_EXECUTABLE_PATH is not set, and no Playwright or system Chromium is installed." })
  }
  if (!existsSync(executablePath)) {
    throw browserErrorDiagnostics.BROWSER_CHROMIUM_NOT_FOUND({ message: `[vitehub:browser] BROWSER_EXECUTABLE_PATH points to ${JSON.stringify(executablePath)}, but no Chromium binary exists at that path on this host.` })
  }
  return executablePath
}

const devToolsListeningLine = /(?:^|\r?\n)DevTools listening on (ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/devtools\/browser\/[a-f0-9-]{36}))\r?\n/i

function parseDevToolsListeningEndpoint(output: string): string | undefined {
  const match = devToolsListeningLine.exec(output)
  if (!match) return undefined
  const port = Number(match[2])
  if (port < 1 || port > 65535) return undefined
  return match[1]
}

function readStartupStderr(child: ChildProcess, onEndpoint: (endpoint: string) => void): { stop: () => void, text: () => string } {
  let output = ""
  const onData = (chunk: Buffer) => {
    output = `${output}${chunk.toString("utf8")}`.slice(-8_192)
    const endpoint = parseDevToolsListeningEndpoint(output)
    if (endpoint) onEndpoint(endpoint)
  }
  child.stderr?.on("data", onData)
  return {
    stop() {
      child.stderr?.off("data", onData)
      child.stderr?.resume()
    },
    text: () => output,
  }
}

function exitError(child: ChildProcess, output: string) {
  if (output.includes("No usable sandbox")) {
    return browserErrorDiagnostics.BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE()
  }
  return browserErrorDiagnostics.BROWSER_R0006({ message: `Chromium exited before its CDP endpoint was ready (${child.exitCode ?? child.signalCode}).` })
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

async function waitForEndpoint(profile: string, child: ChildProcess, timeout: number): Promise<string> {
  let resolveEndpoint!: (endpoint: string) => void
  let rejectEndpoint!: (error: unknown) => void
  const settled = new Promise<string>((resolve, reject) => {
    resolveEndpoint = resolve
    rejectEndpoint = reject
  })
  const startupOutput = readStartupStderr(child, resolveEndpoint)
  const controller = new AbortController()
  const onError = (error: Error) => rejectEndpoint(error)
  const onClose = () => {
    rejectEndpoint(browserProviderError("local", "start Chromium", { cause: exitError(child, startupOutput.text()) }))
  }
  child.once("error", onError)
  child.once("close", onClose)
  const timer = setTimeout(() => {
    controller.abort()
    rejectEndpoint(browserProviderError("local", "start Chromium"))
  }, timeout)
  const pollActivePort = (async () => {
    const startedAt = Date.now()
    let lastError: unknown
    while (!controller.signal.aborted && Date.now() - startedAt < timeout) {
      try {
        const active = await readFile(join(profile, "DevToolsActivePort"), { encoding: "utf8", signal: controller.signal })
        const match = /^(\d+)\r?\n(\/devtools\/browser\/[a-f0-9-]{36})$/i.exec(active.trim())
        if (match && Number(match[1]) >= 1 && Number(match[1]) <= 65535) {
          resolveEndpoint(`ws://127.0.0.1:${match[1]}${match[2]}`)
          return
        }
      }
      catch (error) {
        lastError = error
      }
      await abortableDelay(50, controller.signal)
    }
    if (!controller.signal.aborted) {
      rejectEndpoint(browserProviderError("local", "start Chromium", { cause: lastError }))
    }
  })()
  try {
    return await settled
  }
  finally {
    controller.abort()
    clearTimeout(timer)
    child.off("error", onError)
    child.off("close", onClose)
    startupOutput.stop()
    void pollActivePort
  }
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>(resolve => child.once("exit", () => resolve()))
  child.kill("SIGTERM")
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<false>(resolve => setTimeout(() => resolve(false), 2_000)),
  ])
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL")
    await exited
  }
}

const proxySwitches = ["--no-proxy-server", "--proxy-auto-detect", "--proxy-bypass-list", "--proxy-pac-url", "--proxy-server", "--winhttp-proxy-resolver"]

function assertNoProxySwitches(args: readonly string[]): void {
  const own = args.find(arg => proxySwitches.some(name => arg === name || arg.startsWith(`${name}=`)))
  if (own) {
    throw browserErrorDiagnostics.BROWSER_NETWORK_UNSUPPORTED({ reason: `\`localBrowser({ args })\` sets ${own.split("=")[0]}, but \`network: "public"\` sends every connection of Chromium through the ViteHub egress proxy. Remove the switch from \`args\`.` })
  }
}

function proxiedNetwork(proxy: string): string[] {
  return [
    `--proxy-server=${proxy}`,
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-quic",
  ]
}

interface LaunchedChromium {
  child: ChildProcess
  endpoint: string
  profile: string
  proxy?: EgressProxy
}

async function launchChromium(params: {
  args: readonly string[]
  egress: EgressProxyOptions
  env: Record<string, string | undefined> | undefined
  executablePath: string
  extensions: readonly string[]
  network: "public" | undefined
  noSandbox: boolean
  startupTimeout: number
}): Promise<LaunchedChromium> {
  let profile: string | undefined
  let child: ChildProcess | undefined
  let proxy: EgressProxy | undefined
  try {
    const proxyTask = params.network === "public"
      ? startEgressProxy(params.egress).then((started) => {
          proxy = started
          return started
        })
      : Promise.resolve(undefined)
    const profileTask = mkdtemp(join(tmpdir(), "vitehub-browser-")).then((dir) => {
      profile = dir
      return dir
    })
    const [proxyResult, profileResult] = await Promise.allSettled([proxyTask, profileTask])
    if (proxyResult.status === "rejected") throw proxyResult.reason
    if (profileResult.status === "rejected") throw profileResult.reason
    const profileDir = profileResult.value
    const networkArgs = proxy ? proxiedNetwork(proxy.url) : []
    child = spawn(params.executablePath, [
      "--headless=new",
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-default-apps",
      ...params.extensions,
      "--disable-renderer-backgrounding",
      "--disable-sync",
      "--no-first-run",
      "--password-store=basic",
      "--use-mock-keychain",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      ...(params.noSandbox ? ["--no-sandbox"] : []),
      "about:blank",
      ...params.args,
      ...networkArgs,
    ], {
      env: { ...process.env, ...params.env },
      stdio: ["ignore", "ignore", "pipe"],
    })
    const endpoint = await waitForEndpoint(profileDir, child, params.startupTimeout)
    return { child, endpoint, profile: profileDir, proxy }
  }
  catch (error) {
    if (child) await stopProcess(child).catch(() => {})
    await proxy?.close().catch(() => {})
    if (profile) await rm(profile, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
    throw error
  }
}

interface PooledChromium {
  alive: boolean
  child: ChildProcess
  connecting?: Promise<BrowserControllerLease<CDPClient>>
  control?: BrowserControllerLease<CDPClient>
  endpoint: string
  idleMs: number
  idleTimer?: ReturnType<typeof setTimeout>
  key: string
  profile: string
  proxy?: EgressProxy
  sessions: number
  stopping?: Promise<void>
}

const chromiumPool = new Map<string, PooledChromium>()
const chromiumStarting = new Map<string, Promise<PooledChromium>>()
const egressTokens = new WeakMap<EgressProxyOptions, number>()
let nextEgressToken = 0
let nextPooledSession = 0
let shutdownHookRegistered = false

function registerShutdownCleanup(): void {
  if (shutdownHookRegistered) return
  shutdownHookRegistered = true
  process.once("exit", () => {
    for (const entry of chromiumPool.values()) {
      if (entry.child.exitCode === null && entry.child.signalCode === null) {
        try {
          entry.child.kill("SIGKILL")
        }
        catch {
          // Process already exited during shutdown cleanup.
        }
      }
      try {
        rmSync(entry.profile, { force: true, recursive: true })
      }
      catch {
        // Temp profile removal during exit is best-effort.
      }
    }
    chromiumPool.clear()
  })
}

function unrefStdio(child: ChildProcess): void {
  const stderr = child.stderr
  if (!stderr) return
  const unref: unknown = Reflect.get(stderr, "unref")
  if (typeof unref === "function") Reflect.apply(unref, stderr, [])
}

function poolKey(params: {
  args: readonly string[]
  egress: EgressProxyOptions
  env: Record<string, string | undefined> | undefined
  executablePath: string
  extensions: readonly string[]
  network: "public" | undefined
  noSandbox: boolean
}): string {
  const envEntries = params.env
    ? Object.entries(params.env).filter(([, value]) => value !== undefined).sort(([left], [right]) => left.localeCompare(right))
    : []
  let egressKey = "default"
  if (Object.keys(params.egress).length > 0) {
    let token = egressTokens.get(params.egress)
    if (token === undefined) {
      token = ++nextEgressToken
      egressTokens.set(params.egress, token)
    }
    egressKey = `custom:${token}`
  }
  return JSON.stringify([
    params.executablePath,
    params.noSandbox,
    params.args,
    envEntries,
    params.extensions,
    params.network ?? "any",
    egressKey,
  ])
}

function evictPooled(entry: PooledChromium): Promise<void> {
  if (entry.stopping) return entry.stopping
  entry.alive = false
  if (entry.idleTimer !== undefined) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
  if (chromiumPool.get(entry.key) === entry) chromiumPool.delete(entry.key)
  const control = entry.control
  entry.control = undefined
  entry.stopping = (async () => {
    await Promise.resolve(control?.release()).catch(() => {})
    try {
      await stopProcess(entry.child)
    }
    finally {
      await entry.proxy?.close().catch(() => {})
      await rm(entry.profile, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
    }
  })()
  return entry.stopping
}

function schedulePoolIdle(entry: PooledChromium): void {
  if (!entry.alive || entry.sessions > 0) return
  const control = entry.control
  entry.control = undefined
  if (control) void Promise.resolve(control.release()).catch(() => {})
  entry.child.unref()
  unrefStdio(entry.child)
  entry.proxy?.unref()
  if (entry.idleTimer !== undefined) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = undefined
    if (entry.sessions === 0) void evictPooled(entry)
  }, entry.idleMs)
  entry.idleTimer.unref()
}

async function ensurePooledControl(
  entry: PooledChromium,
  driver: BrowserDriver<CDPBrowserConnection>,
  sessionId: string,
): Promise<BrowserControllerLease<CDPClient>> {
  if (entry.control && entry.alive) return entry.control
  if (entry.connecting) return await entry.connecting
  const pending = (async () => {
    let closedBeforeReady = false
    let lease: BrowserControllerLease<CDPClient> | undefined
    lease = await connectTrackedCDP(
      { endpoint: entry.endpoint, kind: "cdp" },
      { driver, sessionId },
      () => {
        closedBeforeReady = true
        if (lease && entry.control === lease) entry.control = undefined
      },
    )
    if (closedBeforeReady || !entry.alive) {
      await Promise.resolve(lease.release()).catch(() => {})
      throw browserProviderError("local", "connect to Chromium")
    }
    entry.control = lease
    return lease
  })()
  entry.connecting = pending
  try {
    return await pending
  }
  finally {
    if (entry.connecting === pending) entry.connecting = undefined
  }
}

async function acquirePooledChromium(
  key: string,
  idleMs: number,
  launch: () => Promise<LaunchedChromium>,
): Promise<{ entry: PooledChromium, reused: boolean }> {
  for (;;) {
    const existing = chromiumPool.get(key)
    if (existing) {
      if (existing.alive && existing.child.exitCode === null && existing.child.signalCode === null) {
        if (existing.idleTimer !== undefined) {
          clearTimeout(existing.idleTimer)
          existing.idleTimer = undefined
        }
        existing.idleMs = idleMs
        existing.child.ref()
        existing.proxy?.ref()
        existing.sessions++
        return { entry: existing, reused: true }
      }
      void evictPooled(existing)
    }
    const starting = chromiumStarting.get(key)
    if (starting) {
      try {
        await starting
      }
      catch {
        // A failed concurrent launch lets this caller attempt a fresh launch.
      }
      continue
    }
    const pending = (async () => {
      registerShutdownCleanup()
      const launched = await launch()
      const entry: PooledChromium = {
        alive: true,
        child: launched.child,
        endpoint: launched.endpoint,
        idleMs,
        key,
        profile: launched.profile,
        proxy: launched.proxy,
        sessions: 0,
      }
      launched.child.once("exit", () => {
        entry.alive = false
        void evictPooled(entry)
      })
      chromiumPool.set(key, entry)
      return entry
    })()
    chromiumStarting.set(key, pending)
    try {
      const entry = await pending
      if (!entry.alive || entry.child.exitCode !== null || entry.child.signalCode !== null) continue
      entry.sessions++
      return { entry, reused: false }
    }
    finally {
      if (chromiumStarting.get(key) === pending) chromiumStarting.delete(key)
    }
  }
}

async function openPooledContext(
  entry: PooledChromium,
  driver: BrowserDriver<CDPBrowserConnection>,
  sessionId: string,
): Promise<{ browserContextId: string, client: CDPClient, targetId: string }> {
  const control = await ensurePooledControl(entry, driver, sessionId)
  const { client } = control
  const context = await cdpCommand(client, "local", "Target.createBrowserContext", { disposeOnDetach: true })
  if (!isPlainObject(context) || typeof context.browserContextId !== "string" || !context.browserContextId) {
    throw browserProviderError("local", "create a Browser Context")
  }
  const { browserContextId } = context
  try {
    const target = await cdpCommand(client, "local", "Target.createTarget", { browserContextId, url: "about:blank" })
    if (!isPlainObject(target) || typeof target.targetId !== "string" || !target.targetId) {
      throw browserProviderError("local", "open a page target")
    }
    return { browserContextId, client, targetId: target.targetId }
  }
  catch (error) {
    if (entry.alive && entry.control) {
      await cdpCommand(client, "local", "Target.disposeBrowserContext", { browserContextId }).catch(() => {})
    }
    throw error
  }
}

export function localBrowser(options: LocalBrowserOptions = {}): BrowserDriver<CDPBrowserConnection> {
  return localBrowserWithEgress(options, {})
}

/** `localBrowser()` with the options of its egress proxy, such as the DNS lookup. Tests use it to fake DNS answers. */
export function localBrowserWithEgress(
  options: LocalBrowserOptions,
  egress: EgressProxyOptions,
  poolOptions: LocalBrowserPoolOptions = {},
): BrowserDriver<CDPBrowserConnection> {
  if (options?.executablePath !== undefined && (typeof options.executablePath !== "string" || !options.executablePath)) {
    throw browserErrorDiagnostics.BROWSER_R0007({ message: "[vitehub:browser] localBrowser() executablePath must be a non-empty string." })
  }
  const startupTimeout = options.startupTimeout === undefined ? 15_000 : parseDuration(options.startupTimeout, "startupTimeout")
  if (!Number.isFinite(startupTimeout) || startupTimeout <= 0 || startupTimeout > 2_147_483_647) {
    throw browserErrorDiagnostics.BROWSER_R0008({ message: "[vitehub:browser] localBrowser() startupTimeout must be greater than zero and no greater than 2147483647ms." })
  }
  const idleMs = poolOptions.idleMs ?? DEFAULT_POOL_IDLE_MS
  const usePool = poolOptions.pooled !== false
  const driver: BrowserDriver<CDPBrowserConnection> = {
    capabilities: localBrowserCapabilities,
    features: {
      extensions: true,
      liveHandoff: true,
    },
    isolation: "trusted-host",
    name: "local",
    async open(openOptions = {}) {
      if (openOptions.idleTimeout !== undefined) {
        parseDuration(openOptions.idleTimeout, "idleTimeout")
        throw browserProviderError("local", "configure an idle timeout for a local Chromium")
      }
      if (openOptions.network === "public") assertNoProxySwitches(options.args ?? [])
      const paths = extensionPaths(openOptions.extensions)
      const executablePath = resolveExecutable(options, paths.length > 0)
      const optional = openOptions.extensions?.required === false
      if (paths.length && headlessShell.test(basename(executablePath))) {
        if (optional) paths.length = 0
        else throw unsupportedOperation("BROWSER", localBrowserCapabilities, "extensions", "The configured Chromium is the headless shell, which cannot load extensions. Set `executablePath` to a full Chromium.")
      }
      const extensions = paths.length
        ? [`--disable-extensions-except=${paths.join(",")}`, `--load-extension=${paths.join(",")}`]
        : ["--disable-extensions"]
      const noSandbox = options.sandbox === false || process.getuid?.() === 0
      const network = openOptions.network === "public" ? "public" as const : undefined
      const launchParams = {
        args: options.args ?? [],
        egress,
        env: options.env,
        executablePath,
        extensions,
        network,
        noSandbox,
        startupTimeout,
      }

      if (usePool && paths.length === 0) {
        const key = poolKey(launchParams)
        try {
          let acquired = await acquirePooledChromium(key, idleMs, () => launchChromium(launchParams))
          const sessionId = `local:${acquired.entry.child.pid ?? "unknown"}:${++nextPooledSession}`
          let opened: { browserContextId: string, client: CDPClient, targetId: string }
          try {
            opened = await openPooledContext(acquired.entry, driver, sessionId)
          }
          catch (error) {
            acquired.entry.sessions = Math.max(0, acquired.entry.sessions - 1)
            const retryable = acquired.reused
            await evictPooled(acquired.entry)
            if (!retryable) throw error
            acquired = await acquirePooledChromium(key, idleMs, () => launchChromium(launchParams))
            try {
              opened = await openPooledContext(acquired.entry, driver, sessionId)
            }
            catch (retryError) {
              acquired.entry.sessions = Math.max(0, acquired.entry.sessions - 1)
              await evictPooled(acquired.entry)
              throw retryError
            }
          }
          const entry = acquired.entry
          const { browserContextId, client, targetId } = opened
          const onNetworkBlocked = entry.proxy?.onBlocked
          let closed = false
          let closing: Promise<void> | undefined
          const close = async () => {
            if (closed) return
            if (entry.alive && entry.control) {
              try {
                await cdpCommand(client, "local", "Target.disposeBrowserContext", { browserContextId })
              }
              catch (error) {
                if (entry.alive && entry.control && !isContextMissingError(error)) throw error
              }
            }
            closed = true
            entry.sessions = Math.max(0, entry.sessions - 1)
            if (entry.sessions === 0) schedulePoolIdle(entry)
          }
          return {
            close() {
              return closing ??= close().catch((error) => {
                closing = undefined
                throw error
              })
            },
            connection: {
              [attachManagedCDP]: () => leaseManagedPage(client, "local", targetId, onNetworkBlocked),
              endpoint: entry.endpoint,
              kind: "cdp",
              ...(onNetworkBlocked ? { onNetworkBlocked } : {}),
              preferredTargetId: targetId,
            },
            features: { extensions: false },
            id: sessionId,
            ...(entry.proxy ? { networkEnforcement: "connections" as const } : {}),
          }
        }
        catch (error) {
          const code = getViteHubErrorShape(error)?.code
          if (code === "BROWSER_OPERATION_UNSUPPORTED" || code === "BROWSER_PROVIDER_ERROR") throw error
          throw browserProviderError("local", "start Chromium", { cause: error })
        }
      }

      let launched: LaunchedChromium | undefined
      try {
        launched = await launchChromium(launchParams)
        const connection: CDPBrowserConnection = {
          endpoint: launched.endpoint,
          kind: "cdp",
          ...(launched.proxy ? { onNetworkBlocked: launched.proxy.onBlocked } : {}),
        }
        const id = `local:${launched.child.pid ?? "unknown"}`
        if (paths.length) await confirmLocalExtensions(connection, { driver, sessionId: id }, paths, startupTimeout)
        let closed = false
        const { child, profile, proxy } = launched
        return {
          async close() {
            if (closed) return
            closed = true
            try {
              await stopProcess(child)
            }
            finally {
              await proxy?.close()
              await rm(profile, { force: true, recursive: true, maxRetries: 3 })
            }
          },
          connection,
          features: { extensions: paths.length > 0 },
          id,
          ...(proxy ? { networkEnforcement: "connections" as const } : {}),
        }
      }
      catch (error) {
        if (launched) {
          await stopProcess(launched.child).catch(() => {})
          await launched.proxy?.close().catch(() => {})
          await rm(launched.profile, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
        }
        const code = getViteHubErrorShape(error)?.code
        if (code === "BROWSER_OPERATION_UNSUPPORTED") {
          if (optional) return await driver.open({ ...openOptions, extensions: undefined })
          throw error
        }
        if (code === "BROWSER_PROVIDER_ERROR") throw error
        throw browserProviderError("local", "start Chromium", { cause: error })
      }
    },
  }
  return driver
}

export type { CDPBrowserConnection } from "../internal/connections.ts"
