import { isRecord } from "@vite-hub/internal/object"

import { cdp } from "../controllers/cdp.ts"
import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { browserProviderError, sessionErrorCause } from "../errors.ts"
import { attachCDPPage } from "./cdp-page.ts"
import { getCloudflareTerminator } from "./connections.ts"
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

function readViewport(value: unknown): BrowserViewport | undefined {
  if (value === undefined) return
  if (!isRecord(value) || !isPixels(value.width) || !isPixels(value.height) || Object.keys(value).some(key => key !== "width" && key !== "height")) {
    throw invalidInput("Off Cloudflare, `viewport` is `{ width, height }` in CSS pixels. Other viewport fields need Cloudflare Browser Run.")
  }
  return { height: value.height, width: value.width }
}

function readWaitForSelector(value: unknown): PageActionInput["waitForSelector"] {
  if (value === undefined) return
  const valid = isRecord(value) && Object.keys(value).every(key => key === "selector" || key === "timeout")
  const selector = valid ? value.selector : undefined
  const timeout = valid ? value.timeout : undefined
  if (typeof selector !== "string" || !selector || (timeout !== undefined && !isTimeout(timeout))) {
    throw invalidInput("Off Cloudflare, `waitForSelector` is `{ selector, timeout? }` with a timeout in milliseconds from 1 to 300000. It waits until the element is visible.")
  }
  return { selector, timeout }
}

function readScreenshotOptions(value: unknown): BrowserScreenshotOptions | undefined {
  if (value === undefined) return
  const invalid = () => invalidInput("Off Cloudflare, `screenshotOptions` is `{ type?, quality?, fullPage? }`, with `type` set to \"png\", \"jpeg\", or \"webp\".")
  if (!isRecord(value) || Object.keys(value).some(key => key !== "type" && key !== "quality" && key !== "fullPage")) throw invalid()
  const { fullPage, quality, type } = value
  if ((fullPage !== undefined && typeof fullPage !== "boolean") || (quality !== undefined && typeof quality !== "number")) throw invalid()
  if (type !== undefined && type !== "png" && type !== "jpeg" && type !== "webp") throw invalid()
  return { fullPage, quality, type }
}

function readElements(action: BrowserAction, value: unknown): string[] | undefined {
  if (value === undefined) {
    if (action === "scrape") throw invalidInput("The scrape action needs `elements`, such as `[{ selector: \"h1\" }]`.")
    return
  }
  const selectors = Array.isArray(value) ? value.map(element => isRecord(element) && Object.keys(element).length === 1 ? element.selector : undefined) : []
  if (!selectors.length || !selectors.every((selector): selector is string => typeof selector === "string" && selector.length > 0)) {
    throw invalidInput("Off Cloudflare, `elements` is a list of `{ selector }`. Other element fields need Cloudflare Browser Run.")
  }
  return selectors
}

function readInput(action: BrowserAction, input: Record<string, unknown>): PageActionInput {
  const extra = Object.keys(input).find(key => !portableKeys.includes(key))
  if (extra) throw invalidInput(`The \`${extra}\` option needs Cloudflare Browser Run. Off Cloudflare, an action accepts ${portableKeys.map(key => `\`${key}\``).join(", ")}.`)
  const { timeout, url, userAgent } = input
  if (typeof url !== "string" || !url) throw invalidInput("A Browser action needs a URL.")
  if (timeout !== undefined && !isTimeout(timeout)) throw invalidInput("`timeout` is the navigation timeout in milliseconds, an integer from 1 to 300000.")
  if (userAgent !== undefined && typeof userAgent !== "string") throw invalidInput("`userAgent` must be a string.")
  return {
    elements: readElements(action, input.elements),
    screenshot: readScreenshotOptions(input.screenshotOptions),
    timeout: timeout ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
    url,
    userAgent,
    viewport: readViewport(input.viewport),
    waitForSelector: readWaitForSelector(input.waitForSelector),
  }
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

function accessibilityTree(nodes: readonly AXNode[]): BrowserAccessibilityNode | null {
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
  return (root && build(root)[0]) ?? null
}

type PageActionData = { bytes: Uint8Array<ArrayBuffer> } | { value: unknown }

interface PageCommands {
  accessibilityNodes(): Promise<AXNode[]>
}

async function read(page: BrowserPage, commands: PageCommands, action: BrowserAction, input: PageActionInput): Promise<PageActionData> {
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
    case "pdf":
      return { bytes: await page.pdf() }
    case "accessibilityTree":
      return { value: { accessibilityTree: accessibilityTree(await commands.accessibilityNodes()) } }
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
  const [openError, session] = await client.open()
  if (openError) throw sessionErrorCause(openError)
  try {
    const [attachError, control] = await withBrowserTimeout(session.attach(cdp()), () => browserProviderError("cdp", "attach the browser controller"))
    if (attachError) throw sessionErrorCause(attachError)
    try {
      const { page, send } = await attachCDPPage(control.client, { userAgent: input.userAgent, viewport: input.viewport })
      await page.goto(input.url, { timeout: `${input.timeout}ms` })
      if (input.waitForSelector) {
        const { selector, timeout } = input.waitForSelector
        await page.locator(selector).waitFor({ timeout: `${timeout ?? input.timeout}ms` })
      }
      return await read(page, {
        accessibilityNodes: async () => (await send<{ nodes: AXNode[] }>("Accessibility.getFullAXTree")).nodes,
      }, action, input)
    }
    finally {
      const terminate = getCloudflareTerminator(control.client)
      if (terminate) {
        await withBrowserTimeout(terminate(), () => browserProviderError("cdp", "terminate the browser session")).catch(() => {})
      }
      await control.release()
    }
  }
  finally {
    await session.close()
  }
}
