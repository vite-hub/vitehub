import { spawn } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"

import { getViteHubErrorShape, parseDuration } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { localBrowserCapabilities } from "../internal/capabilities.ts"
import { startEgressProxy } from "../internal/egress-proxy.ts"
import { confirmLocalExtensions } from "../internal/local-extensions.ts"
import { browserProviderError } from "../errors.ts"

import type { BrowserDriver, BrowserExtensions } from "../types.ts"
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

type Platform = "darwin" | "linux" | "win32"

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

export function localBrowser(options: LocalBrowserOptions = {}): BrowserDriver<CDPBrowserConnection> {
  return localBrowserWithEgress(options, {})
}

/** `localBrowser()` with the options of its egress proxy, such as the DNS lookup. Tests use it to fake DNS answers. */
export function localBrowserWithEgress(options: LocalBrowserOptions, egress: EgressProxyOptions): BrowserDriver<CDPBrowserConnection> {
  if (options?.executablePath !== undefined && (typeof options.executablePath !== "string" || !options.executablePath)) {
    throw browserErrorDiagnostics.BROWSER_R0007({ message: "[vitehub:browser] localBrowser() executablePath must be a non-empty string." })
  }
  const startupTimeout = options.startupTimeout === undefined ? 15_000 : parseDuration(options.startupTimeout, "startupTimeout")
  if (!Number.isFinite(startupTimeout) || startupTimeout <= 0 || startupTimeout > 2_147_483_647) {
    throw browserErrorDiagnostics.BROWSER_R0008({ message: "[vitehub:browser] localBrowser() startupTimeout must be greater than zero and no greater than 2147483647ms." })
  }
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
      let profile: string | undefined
      let child: ChildProcess | undefined
      let proxy: EgressProxy | undefined
      try {
        const proxyTask = openOptions.network === "public"
          ? startEgressProxy(egress).then((started) => {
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
        const network = proxy ? proxiedNetwork(proxy.url) : []
        child = spawn(executablePath, [
          "--headless=new",
          "--disable-background-networking",
          "--disable-background-timer-throttling",
          "--disable-backgrounding-occluded-windows",
          "--disable-default-apps",
          ...extensions,
          "--disable-renderer-backgrounding",
          "--disable-sync",
          "--no-first-run",
          "--password-store=basic",
          "--use-mock-keychain",
          "--remote-debugging-port=0",
          `--user-data-dir=${profileDir}`,
          ...(options.sandbox === false || process.getuid?.() === 0 ? ["--no-sandbox"] : []),
          "about:blank",
          ...(options.args || []),
          ...network,
        ], {
          env: { ...process.env, ...options.env },
          stdio: ["ignore", "ignore", "pipe"],
        })
        const endpoint = await waitForEndpoint(profileDir, child, startupTimeout)
        const connection: CDPBrowserConnection = { endpoint, kind: "cdp", ...(proxy ? { onNetworkBlocked: proxy.onBlocked } : {}) }
        const id = `local:${child.pid ?? "unknown"}`
        if (paths.length) await confirmLocalExtensions(connection, { driver, sessionId: id }, paths, startupTimeout)
        let closed = false
        return {
          async close() {
            if (closed) return
            closed = true
            try {
              await stopProcess(child!)
            }
            finally {
              await proxy?.close()
              await rm(profile!, { force: true, recursive: true, maxRetries: 3 })
            }
          },
          connection,
          features: { extensions: paths.length > 0 },
          id,
          ...(proxy ? { networkEnforcement: "connections" as const } : {}),
        }
      }
      catch (error) {
        if (child) await stopProcess(child).catch(() => {})
        await proxy?.close().catch(() => {})
        if (profile) await rm(profile, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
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
