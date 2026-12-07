import { isRecord } from "@vite-hub/internal/object"

import { cdp } from "../controllers/cdp.ts"
import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { browserProviderError } from "../errors.ts"
import { attachCDPPage } from "./cdp-page.ts"
import { linksExpression, markdownExpression, scrapeExpression } from "./page-actions.injected.ts"
import { withBrowserTimeout } from "./timeout.ts"

import type { BrowserAccessibilityNode, BrowserAction, BrowserClient, BrowserPage, BrowserScreenshotOptions, BrowserViewport } from "../types.ts"
import type { CDPBrowserConnection } from "./connections.ts"

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000
const MAX_NAVIGATION_TIMEOUT_MS = 300_000

interface PageActionInput {
  elements?: string[]
  screenshot?: BrowserScreenshotOptions
  timeout: number
  url: string
  userAgent?: string
  viewport?: BrowserViewport
  waitForSelector?: { selector: string, timeout?: number }
}

const portableKeys = ["url", "timeout", "viewport", "userAgent", "waitForSelector", "screenshotOptions", "elements"]

function invalidInput(reason: string): Error {
  return browserErrorDiagnostics.BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN({ message: `[vitehub:browser] ${reason}` })
}

function isTimeout(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_NAVIGATION_TIMEOUT_MS
}

function isPixels(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function readInput(action: BrowserAction, input: Record<string, unknown>): PageActionInput {
  const extra = Object.keys(input).find(key => !portableKeys.includes(key))
  if (extra) throw invalidInput(`The \`${extra}\` option needs Cloudflare Browser Run. Off Cloudflare, an action accepts ${portableKeys.map(key => `\`${key}\``).join(", ")}.`)
  const { elements, screenshotOptions, timeout, url, userAgent, viewport, waitForSelector } = input
  if (typeof url !== "string" || !url) throw invalidInput("A Browser action needs a URL.")
  if (timeout !== undefined && !isTimeout(timeout)) throw invalidInput("`timeout` is the navigation timeout in milliseconds, an integer from 1 to 300000.")
  if (userAgent !== undefined && typeof userAgent !== "string") throw invalidInput("`userAgent` must be a string.")
  if (viewport !== undefined && !(isRecord(viewport) && isPixels(viewport.width) && isPixels(viewport.height))) {
    throw invalidInput("`viewport` must be `{ width, height }` in CSS pixels.")
  }
  if (waitForSelector !== undefined && !(isRecord(waitForSelector) && typeof waitForSelector.selector === "string" && waitForSelector.selector
    && Object.keys(waitForSelector).every(key => key === "selector" || key === "timeout")
    && (waitForSelector.timeout === undefined || isTimeout(waitForSelector.timeout)))) {
    throw invalidInput("Off Cloudflare, `waitForSelector` is `{ selector, timeout? }` with a timeout in milliseconds from 1 to 300000. It waits until the element is visible.")
  }
  if (screenshotOptions !== undefined && !isRecord(screenshotOptions)) throw invalidInput("`screenshotOptions` must be `{ type?, quality?, fullPage? }`.")
  if (screenshotOptions && Object.keys(screenshotOptions).some(key => key !== "type" && key !== "quality" && key !== "fullPage")) {
    throw invalidInput("Off Cloudflare, `screenshotOptions` accepts `type`, `quality`, and `fullPage`.")
  }
  const selectors = Array.isArray(elements) ? elements.map(element => isRecord(element) ? element.selector : undefined) : undefined
  if (elements !== undefined && !(selectors?.length && selectors.every(selector => typeof selector === "string" && selector))) {
    throw invalidInput("`elements` must be a list of `{ selector }`.")
  }
  if (action === "scrape" && !selectors) throw invalidInput("The scrape action needs `elements`, such as `[{ selector: \"h1\" }]`.")
  return {
    elements: selectors?.filter((selector): selector is string => typeof selector === "string"),
    screenshot: screenshotOptions as BrowserScreenshotOptions | undefined,
    timeout: isTimeout(timeout) ? timeout : DEFAULT_NAVIGATION_TIMEOUT_MS,
    url,
    userAgent,
    viewport: viewport as BrowserViewport | undefined,
    waitForSelector: waitForSelector as PageActionInput["waitForSelector"],
  }
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(data), char => char.charCodeAt(0))
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

interface AXNode {
  childIds?: string[]
  ignored?: boolean
  name?: { value?: unknown }
  nodeId: string
  parentId?: string
  role?: { value?: unknown }
}

function accessibilityTree(nodes: readonly AXNode[]): BrowserAccessibilityNode | undefined {
  const byId = new Map(nodes.map(node => [node.nodeId, node]))
  const build = (node: AXNode): BrowserAccessibilityNode[] => {
    const children = (node.childIds ?? []).flatMap(id => {
      const child = byId.get(id)
      return child ? build(child) : []
    })
    const role = typeof node.role?.value === "string" ? node.role.value : ""
    const name = typeof node.name?.value === "string" ? node.name.value : ""
    if (node.ignored || ((role === "generic" || role === "none" || role === "") && !name)) return children
    return [{ role, ...(name ? { name } : {}), ...(children.length ? { children } : {}) }]
  }
  const root = nodes.find(node => !node.parentId)
  return root ? build(root)[0] : undefined
}

type PageActionData = { bytes: Uint8Array<ArrayBuffer> } | { value: unknown }

async function read(page: BrowserPage, send: <TResult>(method: string, params?: object) => Promise<TResult>, action: BrowserAction, input: PageActionInput): Promise<PageActionData> {
  switch (action) {
    case "content":
      return { value: await page.content() }
    case "markdown":
      return { value: await page.evaluate(markdownExpression) }
    case "links":
      return { value: await page.evaluate(linksExpression) }
    case "scrape":
      return { value: await page.evaluate(scrapeExpression(input.elements ?? [])) }
    case "screenshot":
      return { bytes: await page.screenshot(input.screenshot) }
    case "snapshot":
      return { value: { content: await page.content(), screenshot: encodeBase64(await page.screenshot(input.screenshot)) } }
    case "pdf": {
      const { data } = await send<{ data: string }>("Page.printToPDF", { printBackground: true })
      return { bytes: decodeBase64(data) }
    }
    case "accessibilityTree": {
      const { nodes } = await send<{ nodes: AXNode[] }>("Accessibility.getFullAXTree")
      return { value: accessibilityTree(nodes) }
    }
    case "json":
      throw browserProviderError("cdp", "run the json action")
  }
}

/**
 * Runs one Browser action in a CDP session: it opens a session, loads the page, reads the data, and closes the session.
 * `content` and `markdown` return text, `screenshot` and `pdf` return bytes, and the others return their JSON data.
 */
export async function readPageAction(client: BrowserClient<CDPBrowserConnection>, action: BrowserAction, raw: Record<string, unknown>): Promise<PageActionData> {
  const input = readInput(action, raw)
  const session = await client.open()
  try {
    const control = await withBrowserTimeout(session.attach(cdp()), () => browserProviderError("cdp", "attach the browser controller"))
    try {
      const { page, send } = await attachCDPPage(control.client, { userAgent: input.userAgent, viewport: input.viewport })
      await page.goto(input.url, { timeout: `${input.timeout}ms` })
      if (input.waitForSelector) {
        const { selector, timeout } = input.waitForSelector
        await page.locator(selector).waitFor({ timeout: `${timeout ?? input.timeout}ms` })
      }
      return await read(page, send, action, input)
    }
    finally {
      await control.release()
    }
  }
  finally {
    await session.close()
  }
}
