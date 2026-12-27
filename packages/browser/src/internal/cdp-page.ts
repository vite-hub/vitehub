import { getViteHubErrorShape, parseDuration } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { decodeBase64 } from "./base64.ts"
import { blockedBrowserUrl, createPublicHostCache, guardPublicNetwork } from "./network-guard.ts"
import { browserProviderError } from "../errors.ts"
import { locatorExpression } from "./cdp-locator.injected.ts"
import { fitsKitesurfViewport, KITESURF_MAX_SIDE, KITESURF_MIN_SIDE } from "./kitesurf.ts"
import { withBrowserTimeout } from "./timeout.ts"

import type { CDPClient } from "../controllers/cdp.ts"
import type { LocatorSpec } from "./cdp-locator.injected.ts"
import type {
  BrowserCookie,
  BrowserLocator,
  BrowserLocatorOptions,
  BrowserLocatorWaitOptions,
  BrowserPage,
  BrowserPageOptions,
  BrowserScreenshotOptions,
} from "../types.ts"

const DEFAULT_TIMEOUT_MS = 30_000

interface AttachedPage {
  page: BrowserPage
  screenshotBase64(options?: BrowserScreenshotOptions): Promise<string>
  send<TResult = unknown>(method: string, params?: object): Promise<TResult>
}

interface CDPCookie {
  domain: string
  expires: number
  httpOnly: boolean
  name: string
  path: string
  sameSite?: "Lax" | "None" | "Strict"
  secure: boolean
  session: boolean
  value: string
}

const blockedNavigationErrors: ReadonlySet<string> = new Set(["net::ERR_BLOCKED_BY_CLIENT", "net::ERR_EMPTY_RESPONSE", "net::ERR_TUNNEL_CONNECTION_FAILED"])

const namedKeyMetadata = new Map<string, { code: string, virtualKeyCode: number }>([
  ["ArrowDown", { code: "ArrowDown", virtualKeyCode: 40 }],
  ["ArrowLeft", { code: "ArrowLeft", virtualKeyCode: 37 }],
  ["ArrowRight", { code: "ArrowRight", virtualKeyCode: 39 }],
  ["ArrowUp", { code: "ArrowUp", virtualKeyCode: 38 }],
  ["Backspace", { code: "Backspace", virtualKeyCode: 8 }],
  ["Delete", { code: "Delete", virtualKeyCode: 46 }],
  ["End", { code: "End", virtualKeyCode: 35 }],
  ["Enter", { code: "Enter", virtualKeyCode: 13 }],
  ["Escape", { code: "Escape", virtualKeyCode: 27 }],
  ["Home", { code: "Home", virtualKeyCode: 36 }],
  ["PageDown", { code: "PageDown", virtualKeyCode: 34 }],
  ["PageUp", { code: "PageUp", virtualKeyCode: 33 }],
  ["Tab", { code: "Tab", virtualKeyCode: 9 }],
])

function keyEventMetadata(key: string) {
  const named = namedKeyMetadata.get(key)
  const letter = /^[a-z]$/i.test(key) ? key.toUpperCase() : undefined
  const digit = /^[0-9]$/.test(key) ? key : undefined
  const code = named?.code ?? (letter ? `Key${letter}` : digit ? `Digit${digit}` : key === " " ? "Space" : undefined)
  const virtualKeyCode = named?.virtualKeyCode ?? letter?.charCodeAt(0) ?? digit?.charCodeAt(0) ?? (key === " " ? 32 : undefined)
  if (!code || virtualKeyCode === undefined) return {}
  return {
    code,
    nativeVirtualKeyCode: virtualKeyCode,
    windowsVirtualKeyCode: virtualKeyCode,
  }
}

function evaluateResult<TResult>(result: { exceptionDetails?: unknown, result?: { value?: TResult } }, operation: string): TResult {
  if (result.exceptionDetails) throw browserProviderError("cdp", operation)
  return result.result?.value as TResult
}

interface EvaluateResponse {
  exceptionDetails?: { exception?: { description?: string }, text?: string }
  result?: { value?: unknown }
}

const asyncFunctionPrototype: unknown = Object.getPrototypeOf(async () => {})
const methodTrivia = String.raw`(?:\s|/\*[^*]*\*+(?:[^/*][^*]*\*+)*/|//[^\r\n\u2028\u2029]*(?=[\r\n\u2028\u2029]|$))`
const identifierMethodName = String.raw`[$\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*`
const literalMethodName = String.raw`"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*"|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*'|(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)n?`
const methodPattern = new RegExp(String.raw`^(?:(async)${methodTrivia}+)?(?:(${identifierMethodName})|(${literalMethodName}))${methodTrivia}*\(`, "u")

function shorthandMethodKey(script: (arg: never) => unknown, source: string): string | undefined {
  const match = methodPattern.exec(source)
  if (!match) return
  const [, asyncPrefix, name, literal] = match
  if (name === "function") return
  if (name === "async" && !asyncPrefix && Object.getPrototypeOf(script) === asyncFunctionPrototype) return
  return literal ?? JSON.stringify(name)
}

function pageScript(script: string | ((arg: never) => unknown), arg: unknown): string {
  if (typeof script === "string") return script
  const source = Function.prototype.toString.call(script)
  const key = shorthandMethodKey(script, source)
  const callable = key === undefined ? `(${source})` : `({${source}})[${key}]`
  return `${callable}(${JSON.stringify(arg) ?? ""})`
}

function kitesurfDeadSessionReason(text: string): string | undefined {
  return /^session is dead \((.+)\)$/.exec(text)?.[1]
}

function kitesurfCommandFailureReason(error: unknown): string | undefined {
  const shape = getViteHubErrorShape(error)
  const text = shape?.code === "BROWSER_PROVIDER_ERROR" && shape.details?.provider === "cdp"
    ? shape.details.operation
    : isNativeError(error) ? error.message : error
  if (typeof text !== "string") return
  return kitesurfDeadSessionReason(text.replace(/^(?:PageScript\.evaluate: |(?:Page\.captureScreenshot failed: getRenderPort failed: )?PageScript )/, ""))
}

const useChromium = (requirement: "fullChromium" | "scale") => `Open the session with \`browser.open({ require: ["${requirement}"] })\` to use Chromium on Browser Run.`

function screenshotParams(options: BrowserScreenshotOptions, kitesurf: boolean) {
  const { type = "png", quality, fullPage = false, scale } = options
  const invalid = (reason: string) => browserErrorDiagnostics.BROWSER_SCREENSHOT_OPTIONS_INVALID({ reason })
  if (type !== "png" && type !== "jpeg" && type !== "webp") throw invalid(`\`type\` must be "png", "jpeg", or "webp".`)
  if (quality !== undefined && type === "png") throw invalid("`quality` applies only to JPEG and WebP images.")
  if (quality !== undefined && !(Number.isInteger(quality) && quality >= 0 && quality <= 100)) throw invalid("`quality` must be an integer from 0 to 100.")
  if (scale !== undefined && !(Number.isFinite(scale) && scale > 0)) throw invalid("`scale` must be a number greater than 0.")
  if (kitesurf && scale !== undefined && scale !== 1) throw invalid(`Kitesurf supports only a screenshot scale of 1. ${useChromium("scale")}`)
  if (kitesurf && quality === 0) throw invalid(`Kitesurf supports screenshot quality from 1 to 100. ${useChromium("fullChromium")}`)
  return { format: type, fullPage, quality, scale }
}

function assertKitesurfViewport({ width, height }: { width: number, height: number }) {
  if (fitsKitesurfViewport({ width, height })) return
  throw browserErrorDiagnostics.BROWSER_DEFINITION_INVALID({
    reason: `Kitesurf cannot use a ${width} × ${height} viewport. Each side must be from ${KITESURF_MIN_SIDE} to ${KITESURF_MAX_SIDE} pixels, and the viewport can have at most 2560 × 1440 pixels. Use a smaller viewport, or pass it to \`browser.open({ viewport })\` to use Chromium on Browser Run.`,
  })
}

interface ScreenshotBounds { height: number, width: number, x: number, y: number }
interface PageSize extends ScreenshotBounds { fullHeight: number, fullWidth: number }

const pageSizeExpression = `(() => {
  const root = document.scrollingElement ?? document.documentElement
  return {
    fullHeight: Math.max(innerHeight, root.scrollHeight),
    fullWidth: Math.max(innerWidth, root.scrollWidth),
    height: innerHeight,
    width: innerWidth,
    x: scrollX,
    y: scrollY,
  }
})()`

function timeoutOf(options: { timeout?: Duration }): number {
  return options.timeout === undefined ? DEFAULT_TIMEOUT_MS : parseDuration(options.timeout, "timeout")
}

async function pollUntil(deadline: number, operation: string, check: (remainingMs: number) => Promise<boolean>): Promise<void> {
  do {
    if (await check(Math.max(0, deadline - Date.now()))) return
    await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))))
  } while (Date.now() < deadline)
  throw browserProviderError("cdp", operation)
}

type RunQueued = <TResult>(operation: string, run: () => Promise<TResult>, timeoutMs?: number, invalidateOnTimeout?: boolean) => Promise<TResult>

class CDPBrowserLocator implements BrowserLocator {
  constructor(
    private readonly send: AttachedPage["send"],
    private readonly locator: LocatorSpec,
    private readonly clickLocator: (locator: LocatorSpec) => Promise<void>,
    private readonly assertPageUsable: () => void,
    private readonly runQueued: RunQueued,
    private readonly kitesurf: boolean,
  ) {}

  private async evaluate<TResult>(
    operation: Parameters<typeof locatorExpression>[0],
    value?: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    invalidateOnTimeout = true,
  ): Promise<TResult> {
    const operationName = `${operation} Browser locator ${JSON.stringify(this.locator.selector)}`
    const result = await this.runQueued(operationName, () => this.send<{
      exceptionDetails?: unknown
      result?: { value?: TResult }
    }>("Runtime.evaluate", {
      awaitPromise: true,
      expression: locatorExpression(operation, this.locator, value),
      returnByValue: true,
    }), timeoutMs, invalidateOnTimeout)
    return evaluateResult(result, operationName)
  }

  async click(): Promise<void> {
    await this.clickLocator(this.locator)
  }

  async attribute(name: string): Promise<string | null> {
    return await this.evaluate<string | null>("attribute", name)
  }

  async count(): Promise<number> {
    return await this.evaluate<number>("count")
  }

  async fill(value: string): Promise<void> {
    await this.evaluate("fill", value)
  }

  async hover(): Promise<void> {
    const operation = `hover over Browser locator ${JSON.stringify(this.locator.selector)}`
    await this.runQueued(operation, async () => {
      const point = evaluateResult(await this.send<{ exceptionDetails?: unknown, result?: { value?: { x: number, y: number } } }>("Runtime.evaluate", {
        expression: locatorExpression("hover", this.locator),
        returnByValue: true,
      }), operation)
      this.assertPageUsable()
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
      if (this.kitesurf) {
        this.assertPageUsable()
        const result = await this.send<EvaluateResponse>("Runtime.evaluate", { awaitPromise: true, expression: "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))" })
        if (result.exceptionDetails) throw browserProviderError("cdp", operation)
      }
    })
  }

  async inputValue(): Promise<string> {
    return await this.evaluate<string>("inputValue")
  }

  async select(value: string): Promise<void> {
    await this.evaluate("select", value)
  }

  async text(): Promise<string> {
    return await this.evaluate<string>("text")
  }

  async waitFor(options: BrowserLocatorWaitOptions = {}): Promise<void> {
    await pollUntil(
      Date.now() + timeoutOf(options),
      `wait for Browser locator ${JSON.stringify(this.locator.selector)}`,
      remainingMs => this.evaluate<boolean>("visible", undefined, remainingMs, false),
    )
  }
}

/** Controls the page target that the connection names, else the first page target of the browser, or a new one. */
export async function attachCDPPage(client: CDPClient, options: BrowserPageOptions = {}): Promise<AttachedPage> {
  const kitesurf = client.engine === "kitesurf"
  const { network } = options
  if (kitesurf && options.viewport) assertKitesurfViewport(options.viewport)
  if (kitesurf && network === "public") {
    throw browserErrorDiagnostics.BROWSER_NETWORK_UNSUPPORTED({ reason: "Kitesurf cannot intercept the requests of a page, so it cannot enforce `network: \"public\"`." })
  }
  const setupDeadline = Date.now() + DEFAULT_TIMEOUT_MS
  const setup = <TResult>(promise: Promise<TResult>, operation: string) => withBrowserTimeout(
    promise,
    () => browserProviderError("cdp", operation),
    { timeoutMs: Math.max(0, setupDeadline - Date.now()) },
  )
  let targetId = client.preferredTargetId
  if (!targetId) {
    const targets = await setup(client.send<{
      targetInfos?: Array<{ targetId?: string, type?: string }>
    }>("Target.getTargets"), "find the browser page target")
    const pages = targets.targetInfos?.filter(target => target.type === "page") ?? []
    targetId = pages[0]?.targetId
    if (!targetId) {
      const created = await setup(client.send<{ targetId?: string }>("Target.createTarget", {
        url: "about:blank",
      }), "create the browser page target")
      targetId = created.targetId
    }
  }
  if (!targetId) throw browserProviderError("cdp", "create the browser page target")

  const attached = await setup(client.send<{ sessionId?: string }>("Target.attachToTarget", {
    flatten: true,
    targetId,
  }), "attach to the browser page target")
  if (!attached.sessionId) throw browserProviderError("cdp", "attach to the browser page target")
  const sessionId = attached.sessionId
  let pageFailure: unknown
  const assertPageUsable = () => {
    if (pageFailure) throw pageFailure
  }
  const invalidatePage = (error: Error) => {
    pageFailure ??= error
  }
  let crashFailure: Error | undefined
  const pageStopped = new AbortController()
  const crashPage = (reason?: string) => {
    if (crashFailure) return crashFailure
    crashFailure = browserErrorDiagnostics.BROWSER_PAGE_CRASHED({ engine: kitesurf ? "kitesurf" : "chromium", reason })
    invalidatePage(crashFailure)
    pageStopped.abort(crashFailure)
    return crashFailure
  }
  const checkCommand = async <TResponse extends EvaluateResponse & { errorText?: string }>(method: string, sendCommand: () => Promise<TResponse>): Promise<TResponse> => {
    const response = await sendCommand().catch((error: unknown) => {
      const reason = kitesurf ? kitesurfCommandFailureReason(error) : undefined
      throw reason ? crashPage(reason) : error
    })
    if (kitesurf) {
      let reason: string | undefined
      if (method === "Runtime.evaluate") {
        const description = response?.exceptionDetails?.exception?.description
        const prefix = "PageScript.evaluate: "
        if (typeof description === "string" && description.startsWith(prefix)) {
          reason = kitesurfDeadSessionReason(description.slice(prefix.length))
        }
      }
      else if (method === "Page.navigate" && typeof response?.errorText === "string") {
        reason = kitesurfDeadSessionReason(response.errorText)
      }
      if (reason) throw crashPage(reason)
    }
    return response
  }
  const sendWithSignal = <TResult>(signal: AbortSignal, method: string, params: object = {}) => {
    if (signal.aborted) return Promise.reject(signal.reason ?? browserProviderError("cdp", `cancel ${method} after timeout`))
    return new Promise<TResult>((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(signal.reason ?? browserProviderError("cdp", `cancel ${method} after timeout`))
      }
      const cleanup = () => signal.removeEventListener("abort", onAbort)
      signal.addEventListener("abort", onAbort, { once: true })
      checkCommand(method, () => client.send<TResult & EvaluateResponse & { errorText?: string }>(method, params, sessionId)).then(
        value => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        },
        error => {
          if (settled) return
          settled = true
          cleanup()
          reject(error)
        },
      )
    })
  }
  const send = <TResult>(method: string, params?: object) => sendWithSignal<TResult>(pageStopped.signal, method, params)
  client.on("Inspector.targetCrashed", (_params, eventSessionId) => {
    if (eventSessionId === sessionId) crashPage()
  })
  const checkPublicHost = network === "public" ? createPublicHostCache() : undefined
  let lastBlocked: { reason: string, url: string } | undefined
  if (network === "public") {
    client.onNetworkBlocked?.((block) => {
      lastBlocked = block
    })
  }
  const pendingSetupOps = new Set<string>()
  const trackSetup = <TResult>(operation: string, promise: Promise<TResult>): Promise<TResult> => {
    pendingSetupOps.add(operation)
    return promise.finally(() => {
      pendingSetupOps.delete(operation)
    })
  }
  const setupTasks: Array<Promise<unknown>> = [
    trackSetup("enable the browser page", send("Page.enable")),
    trackSetup("enable browser page lifecycle events", send("Page.setLifecycleEventsEnabled", { enabled: true })),
  ]
  const frameTreeTask = trackSetup(
    "read the browser page frame tree",
    send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree"),
  )
  setupTasks.push(frameTreeTask)
  if (options.viewport) {
    const { width, height } = options.viewport
    setupTasks.push(trackSetup("set the browser page viewport", send("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: 1,
      height,
      mobile: false,
      width,
    })))
  }
  if (options.userAgent) {
    setupTasks.push(trackSetup("set the browser page user agent", send("Emulation.setUserAgentOverride", { userAgent: options.userAgent })))
  }
  if (network === "public") {
    setupTasks.push(trackSetup("intercept the requests of the browser page", guardPublicNetwork(client, { sessionId, targetId }, (url, reason) => {
      lastBlocked = { reason, url }
    }, (targetType) => {
      const error = browserErrorDiagnostics.BROWSER_NETWORK_UNSUPPORTED({
        reason: `The browser could not enforce \`network: "public"\` on a child target of type ${JSON.stringify(targetType)}. The Browser Page cannot run more steps.`,
      })
      invalidatePage(error)
      pageStopped.abort(error)
    }, {
      checkHost: checkPublicHost,
      skipHostResolution: client.onNetworkBlocked !== undefined,
    })))
  }
  await withBrowserTimeout(
    Promise.all(setupTasks),
    () => browserProviderError("cdp", pendingSetupOps.values().next().value ?? "configure the browser page"),
    { timeoutMs: Math.max(0, setupDeadline - Date.now()) },
  )
  const frameTree = await frameTreeTask
  const mainFrameId = frameTree.frameTree?.frame?.id
  if (network === "public") assertPageUsable()
  let pageQueue = Promise.resolve()
  const queuePageOperation = <TResult>(operation: () => Promise<TResult>) => {
    let release = () => {}
    const completed = new Promise<void>((resolve) => {
      release = resolve
    })
    const result = pageQueue.then(operation)
    result.then(release, release)
    pageQueue = pageQueue.then(() => completed, () => completed)
    return { promise: result, release }
  }
  const runBarrier = (
    operation: string,
    timeoutMs: number,
    run: (signal: AbortSignal) => Promise<void>,
    onStartedTimeout?: (error: Error) => void,
  ) => {
    assertPageUsable()
    let expired = false
    let started = false
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, pageStopped.signal])
    const barrier = pageQueue.then(async () => {
      if (expired) return
      assertPageUsable()
      started = true
      await run(signal)
    })
    pageQueue = barrier.catch(() => {})
    return withBrowserTimeout(barrier, () => browserProviderError("cdp", operation), {
      timeoutMs,
      onTimeout: (error) => {
        expired = true
        controller.abort(error)
        if (started) {
          onStartedTimeout?.(error)
          invalidatePage(error)
        }
      },
    })
  }

  let clickFailure: unknown
  const runClick = async (locator: LocatorSpec, signal: AbortSignal) => {
    let pointerDown = false
    let navigationRequested = false
    let navigationStopped = false
    let resolveStopped = () => {}
    let rejectStopped: ((error: unknown) => void) | undefined
    let waitingForStopped = false
    const stopped = new Promise<void>((resolve, reject) => {
      resolveStopped = resolve
      rejectStopped = reject
    })
    const abortNavigation = () => {
      if (waitingForStopped) rejectStopped?.(signal.reason ?? browserProviderError("cdp", "cancel navigation after click timeout"))
    }
    const stopNavigation = client.on("Page.frameRequestedNavigation", (params, eventSessionId) => {
      const event = params as { frameId?: unknown }
      if (eventSessionId === sessionId && event.frameId === mainFrameId) navigationRequested = true
    })
    const onNavigationDone = (params: unknown, eventSessionId?: string) => {
      const event = params as { frameId?: unknown }
      if (eventSessionId !== sessionId || event.frameId !== mainFrameId || !navigationRequested) return
      navigationStopped = true
      resolveStopped()
    }
    const stopLoading = client.on("Page.frameStoppedLoading", onNavigationDone)
    const stopSameDocumentNavigation = client.on("Page.navigatedWithinDocument", onNavigationDone)
    signal.addEventListener("abort", abortNavigation, { once: true })
    try {
      const result = await sendWithSignal<{ exceptionDetails?: unknown, result?: { value?: { x: number, y: number } } }>(signal, "Runtime.evaluate", {
        awaitPromise: true,
        expression: locatorExpression("click", locator),
        returnByValue: true,
      })
      const point = evaluateResult<{ x: number, y: number }>(result, `click Browser locator ${JSON.stringify(locator.selector)}`)
      await sendWithSignal(signal, "Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
      await sendWithSignal(signal, "Input.dispatchMouseEvent", { button: "left", clickCount: 1, type: "mousePressed", ...point })
      pointerDown = true
      await sendWithSignal(signal, "Input.dispatchMouseEvent", { button: "left", clickCount: 1, type: "mouseReleased", ...point })
      pointerDown = false
      await new Promise(resolve => setTimeout(resolve, 0))
      if (navigationRequested && !navigationStopped) {
        if (signal.aborted) throw signal.reason ?? browserProviderError("cdp", "cancel navigation after click timeout")
        waitingForStopped = true
        try {
          await stopped
        }
        finally {
          waitingForStopped = false
        }
      }
    }
    catch (error) {
      if (pointerDown) invalidatePage(error instanceof Error ? error : browserProviderError("cdp", "release the Browser pointer"))
      throw error
    }
    finally {
      signal.removeEventListener("abort", abortNavigation)
      stopNavigation()
      stopLoading()
      stopSameDocumentNavigation()
    }
  }
  const clickLocator = (locator: LocatorSpec) => {
    assertPageUsable()
    if (clickFailure) return Promise.reject(clickFailure)
    return runBarrier(
      `click Browser locator ${JSON.stringify(locator.selector)}`,
      DEFAULT_TIMEOUT_MS,
      async (signal) => {
        if (clickFailure) throw clickFailure
        await runClick(locator, signal)
      },
      (error) => { clickFailure ??= error },
    )
  }

  const runQueued: RunQueued = async <TResult>(operation: string, run: () => Promise<TResult>, timeoutMs = DEFAULT_TIMEOUT_MS, invalidateOnTimeout = true): Promise<TResult> => {
    assertPageUsable()
    let expired = false
    let started = false
    const queued = queuePageOperation(async () => {
      if (expired) throw browserProviderError("cdp", operation)
      assertPageUsable()
      started = true
      return await run()
    })
    return await withBrowserTimeout(queued.promise, () => browserProviderError("cdp", operation), {
      timeoutMs,
      onTimeout: (error) => {
        expired = true
        queued.release()
        if (started && invalidateOnTimeout) invalidatePage(error)
      },
    })
  }

  const evaluatePage = async (expression: string, operation: string, timeoutMs?: number) => {
    const result = await runQueued(operation, () => send<EvaluateResponse>("Runtime.evaluate", {
      awaitPromise: true,
      expression,
      returnByValue: true,
    }), timeoutMs)
    if (result.exceptionDetails) {
      const { exception, text } = result.exceptionDetails
      const detail = exception?.description ?? text ?? "the page threw"
      throw browserProviderError("cdp", `${operation} (${detail})`)
    }
    return result.result?.value
  }

  const evaluatePageText = async (expression: string, operation: string) => {
    const value = await evaluatePage(expression, operation)
    if (typeof value !== "string") throw browserProviderError("cdp", operation)
    return value
  }

  function evaluate(expression: string): Promise<unknown>
  function evaluate<TResult>(fn: () => TResult): Promise<Awaited<TResult>>
  function evaluate<TArg, TResult>(fn: (arg: TArg) => TResult, arg: TArg): Promise<Awaited<TResult>>
  async function evaluate(script: string | ((arg: never) => unknown), arg?: unknown): Promise<unknown> {
    return await evaluatePage(pageScript(script, arg), "evaluate the page function")
  }

  const screenshotBase64 = async (options: BrowserScreenshotOptions = {}): Promise<string> => {
    assertPageUsable()
    const { format, fullPage, quality, scale } = screenshotParams(options, kitesurf)
    const { data } = await runQueued("take a page screenshot", async () => {
      let bounds: ScreenshotBounds | undefined
      if (fullPage || (scale !== undefined && scale !== 1)) {
        const sizeTask = send<{ result?: { value?: PageSize } }>("Runtime.evaluate", { expression: pageSizeExpression, returnByValue: true })
        const layoutTask = fullPage && !kitesurf
          ? send<{ cssContentSize: ScreenshotBounds }>("Page.getLayoutMetrics")
          : undefined
        const [{ result }, layout] = await Promise.all([sizeTask, layoutTask])
        const size = result?.value
        if (!size) throw browserProviderError("cdp", "read the page size for a screenshot")
        if (layout) {
          const { cssContentSize } = layout
          bounds = {
            ...cssContentSize,
            height: Math.max(cssContentSize.height, size.height),
            width: Math.max(cssContentSize.width, size.width),
          }
        }
        else if (fullPage) {
          bounds = { height: size.fullHeight, width: size.fullWidth, x: 0, y: 0 }
        }
        else {
          bounds = { height: size.height, width: size.width, x: size.x, y: size.y }
        }
      }
      return await send<{ data: string }>("Page.captureScreenshot", {
        captureBeyondViewport: fullPage,
        ...(bounds ? { clip: { ...bounds, scale: scale ?? 1 } } : {}),
        format,
        ...(quality === undefined ? {} : { quality }),
      })
    })
    return data
  }

  const page: BrowserPage = {
    async addInitScript(script: string | ((arg: never) => unknown), arg?: unknown) {
      const source = pageScript(script, arg)
      await runQueued("add a page init script", () => send("Page.addScriptToEvaluateOnNewDocument", { source }))
    },
    async addStyle(css) {
      const expression = `(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)}); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] })()`
      await evaluatePage(expression, "add page CSS")
    },
    evaluate,
    async screenshot(options = {}) {
      return decodeBase64(await screenshotBase64(options))
    },
    async setCookies(cookies) {
      await runQueued("set browser cookies", () => send("Network.setCookies", { cookies }))
    },
    async cookies() {
      const { cookies } = await runQueued("read browser cookies", async () => {
        const { result } = await send<{ result?: { value?: string } }>("Runtime.evaluate", { expression: "location.href", returnByValue: true })
        return await send<{ cookies: CDPCookie[] }>("Network.getCookies", { urls: [result?.value ?? ""] })
      })
      return cookies.map(({ expires, name, value, domain, path, httpOnly, sameSite, secure, session }): BrowserCookie => ({
        domain,
        name,
        path,
        value,
        ...(session ? {} : { expires }),
        httpOnly,
        ...(sameSite ? { sameSite } : {}),
        secure,
      }))
    },
    async pdf() {
      const operation = "print the page to PDF"
      const { data, error } = await runQueued(operation, () => send<{ data: string, error?: string }>("Page.printToPDF", { printBackground: true }))
      if (error !== undefined) throw browserProviderError("cdp", operation, { cause: error })
      return decodeBase64(data)
    },
    async url() {
      return await evaluatePageText("location.href", "read the page URL")
    },
    async waitForLoad(options = {}) {
      assertPageUsable()
      const operation = "wait for the page to load"
      const timeoutMs = timeoutOf(options)
      const deadline = Date.now() + timeoutMs
      let loadSeen = false
      let resolveLoad = () => {}
      let rejectLoad: ((error: unknown) => void) | undefined
      let waitingForLoad = false
      const loaded = new Promise<void>((resolve, reject) => {
        resolveLoad = resolve
        rejectLoad = reject
      })
      const onAbort = () => {
        if (waitingForLoad) rejectLoad?.(pageStopped.signal.reason ?? browserProviderError("cdp", operation))
      }
      let stopLoad: (() => void) | undefined
      try {
        const readyState = await runQueued(operation, async () => {
          stopLoad = client.on("Page.lifecycleEvent", (params, eventSessionId) => {
            if (eventSessionId !== sessionId || !params || typeof params !== "object") return
            const name: unknown = Reflect.get(params, "name")
            if (name !== "load") return
            const frameId: unknown = Reflect.get(params, "frameId")
            if (mainFrameId && typeof frameId === "string" && frameId !== mainFrameId) return
            loadSeen = true
            resolveLoad()
          })
          const result = await send<EvaluateResponse>("Runtime.evaluate", {
            awaitPromise: true,
            expression: "document.readyState",
            returnByValue: true,
          })
          if (result.exceptionDetails) {
            const { exception, text } = result.exceptionDetails
            const detail = exception?.description ?? text ?? "the page threw"
            throw browserProviderError("cdp", `${operation} (${detail})`)
          }
          return result.result?.value
        }, timeoutMs, false)
        if (readyState === "complete" || loadSeen) return
        if (pageStopped.signal.aborted) throw pageStopped.signal.reason ?? browserProviderError("cdp", operation)
        pageStopped.signal.addEventListener("abort", onAbort, { once: true })
        waitingForLoad = true
        await withBrowserTimeout(
          loaded,
          () => browserProviderError("cdp", operation),
          { timeoutMs: Math.max(0, deadline - Date.now()) },
        )
      }
      finally {
        waitingForLoad = false
        pageStopped.signal.removeEventListener("abort", onAbort)
        stopLoad?.()
      }
    },
    async content() {
      const doctype = "document.doctype ? new XMLSerializer().serializeToString(document.doctype) : \"\""
      return await evaluatePageText(`(${doctype}) + (document.documentElement?.outerHTML ?? "")`, "read the page HTML")
    },
    async title() {
      return await evaluatePageText("document.title", "read the page title")
    },
    async goto(url, options = {}) {
      assertPageUsable()
      const timeoutMs = timeoutOf(options)
      const { waitUntil = "load" } = options
      if (waitUntil !== "load" && waitUntil !== "networkidle") {
        throw browserErrorDiagnostics.BROWSER_GOTO_OPTIONS_INVALID({ reason: `\`waitUntil\` must be "load" or "networkidle", not ${JSON.stringify(waitUntil)}.` })
      }
      const lifecycleEvents = waitUntil === "networkidle" ? ["load", "networkIdle"] : ["load"]
      const operation = `navigate to ${JSON.stringify(url)}`
      await runBarrier(operation, timeoutMs, async (signal) => {
        let navigationLoaderId: string | undefined
        const seen = new Map<string, Set<string>>()
        const reached = (loaderId: string) => lifecycleEvents.every(name => seen.get(loaderId)?.has(name))
        let resolveLoad = () => {}
        let rejectLoad: ((error: unknown) => void) | undefined
        let waitingForLoad = false
        const loaded = new Promise<void>((resolve, reject) => {
          resolveLoad = resolve
          rejectLoad = reject
        })
        const abortLoad = () => {
          if (waitingForLoad) rejectLoad?.(signal.reason ?? browserProviderError("cdp", "cancel navigation after timeout"))
        }
        const stopLoad = client.on("Page.lifecycleEvent", (params, eventSessionId) => {
          const event = params as { loaderId?: unknown, name?: unknown }
          if (eventSessionId !== sessionId || typeof event.name !== "string" || !lifecycleEvents.includes(event.name) || typeof event.loaderId !== "string") return
          const names = seen.get(event.loaderId) ?? new Set()
          seen.set(event.loaderId, names.add(event.name))
          if (event.loaderId === navigationLoaderId && reached(event.loaderId)) resolveLoad()
        })
        signal.addEventListener("abort", abortLoad, { once: true })
        try {
          if (network === "public") {
            const reason = await blockedBrowserUrl(url, checkPublicHost)
            if (reason) throw browserErrorDiagnostics.BROWSER_NETWORK_BLOCKED({ reason, url })
            lastBlocked = undefined
          }
          const navigation = await sendWithSignal<{ errorText?: string, loaderId?: string }>(signal, "Page.navigate", { url })
          if (navigation.errorText) {
            if (lastBlocked && blockedNavigationErrors.has(navigation.errorText)) throw browserErrorDiagnostics.BROWSER_NETWORK_BLOCKED(lastBlocked)
            throw browserProviderError("cdp", `${operation} (${navigation.errorText})`)
          }
          navigationLoaderId = navigation.loaderId
          if (navigationLoaderId && !reached(navigationLoaderId)) {
            if (signal.aborted) throw signal.reason ?? browserProviderError("cdp", "cancel navigation after timeout")
            waitingForLoad = true
            try {
              await loaded
            }
            finally {
              waitingForLoad = false
            }
          }
        }
        finally {
          signal.removeEventListener("abort", abortLoad)
          stopLoad()
        }
      })
    },
    locator(selector: string, options: BrowserLocatorOptions = {}) {
      return new CDPBrowserLocator(send, { selector, ...options }, clickLocator, assertPageUsable, runQueued, kitesurf)
    },
    async press(key) {
      const metadata = keyEventMetadata(key)
      await runQueued(`press Browser key ${JSON.stringify(key)}`, async () => {
        let keyDown = false
        try {
          await send("Input.dispatchKeyEvent", { key, ...metadata, text: key === "Enter" ? "\r" : [...key].length === 1 ? key : undefined, type: "keyDown" })
          keyDown = true
          await send("Input.dispatchKeyEvent", { key, ...metadata, type: "keyUp" })
        }
        catch (error) {
          if (keyDown) invalidatePage(error instanceof Error ? error : browserProviderError("cdp", "release the Browser key"))
          throw error
        }
      })
    },
  }

  return { page, screenshotBase64, send }
}
