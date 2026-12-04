import { H3 } from "h3"
import { expect, vi } from "vitest"

import { createCommentsHandler } from "../src/runtime/handler.ts"
import { createComments } from "./harness.ts"

import type { ViteHubPageMenuItem } from "@vite-hub/internal/runtime/page-tools-loader"
import type { CommentsHandlerOptions } from "../src/runtime/handler.ts"
import type { DefineCommentsOptions } from "../src/types.ts"

/** One request that the overlay sent, with the headers that the server read. */
export interface SentRequest {
  method: string
  path: string
  headers: Headers
  body: unknown
}

/**
 * The real Comments API, in memory, behind the page's `fetch`. The overlay talks to it as it does on a site, so a test
 * sees what the server stored.
 */
export async function serveComments(options: DefineCommentsOptions = {}, handler: Partial<Omit<CommentsHandlerOptions, "comments">> = {}) {
  const comments = await createComments(options)
  const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false, ...handler }))
  const requests: SentRequest[] = []
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input), location.href)
    const request = new Request(url, init)
    const body: unknown = init.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method: request.method, path: `${url.pathname}${url.search}`, headers: request.headers, body })
    return await app.fetch(request)
  })
  vi.stubGlobal("fetch", fetch)
  return { comments, requests, fetch }
}

/** A pill segment and the page tools context that the loader gives the Comments tool. */
export function pageTools(options: { open?: boolean, linked?: boolean } = {}) {
  const pill = document.createElement("vitehub-pill")
  const bar = document.createElement("vitehub-tool")
  bar.slot = "comments"
  pill.append(bar)
  document.documentElement.append(pill)
  const menu = document.createElement("vitehub-account")
  const items = menu.attachShadow({ mode: "open" })
  pill.append(menu)
  let windowBody: HTMLElement | undefined
  const controller = new AbortController()
  const context = {
    tool: { id: "comments", label: "Comments", icon: "i-lucide-message-square-text", script: "/overlay.js" },
    bar,
    signal: controller.signal,
    open: options.open ?? options.linked ?? false,
    linked: options.linked ?? false,
    exit: vi.fn(),
    onOpen: vi.fn(),
    beforeExit: vi.fn(),
    openTool: vi.fn(async () => false),
    menu: vi.fn((entries: readonly ViteHubPageMenuItem[]) => items.replaceChildren(...entries.map((entry) => {
      const item = Object.assign(document.createElement("button"), { type: "button", textContent: entry.label })
      item.setAttribute("role", "menuitem")
      item.dataset.item = entry.id
      if (entry.keys) item.append(Object.assign(document.createElement("kbd"), { textContent: entry.keys }))
      item.addEventListener("click", entry.press)
      return item
    }))),
    createTab: vi.fn(() => document.createElement("vitehub-tab")),
    createWindow: vi.fn(() => {
      windowBody = document.createElement("div")
      document.body.append(windowBody)
      return { body: windowBody, show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), syncColorScheme: vi.fn() }
    }),
  }
  return {
    pill,
    bar,
    context,
    controller,
    /** The shadow root of the list in the pill's window. */
    panel: () => windowBody?.firstElementChild?.shadowRoot ?? undefined,
  }
}

export async function startOverlay(tools: ReturnType<typeof pageTools>) {
  const { default: start } = await import("../src/overlay/index.ts")
  const cleanup = start(tools.context)
  const overlay = document.querySelector<HTMLElement>("vitehub-comments")!
  return { overlay, shadow: overlay.shadowRoot!, cleanup }
}

export function menuItem(bar: HTMLElement, label: string): HTMLButtonElement | null {
  const items = bar.parentElement?.querySelector("vitehub-account")?.shadowRoot?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []
  return [...items].find(item => item.textContent.startsWith(label)) ?? null
}

/** The toolbar button of the pill segment with this title, or the item of the pill's menu with this text. */
export function tool(bar: HTMLElement, title: string): HTMLButtonElement | null {
  return bar.shadowRoot?.querySelector<HTMLButtonElement>(`button[title^="${title}"]`) ?? menuItem(bar, title)
}

/** The **Comments** button of the segment, which says the open count. */
export function commentsButton(bar: HTMLElement): HTMLButtonElement | null {
  return bar.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label^="Comments"]') ?? null
}

/**
 * Opens the list of the page's threads as a person does: **All comments** in the pill's menu, which is there when the
 * page has a comment. A person who may only read has the **Comments** button for it.
 */
export async function openList(bar: HTMLElement) {
  const show = bar.shadowRoot?.querySelector<HTMLButtonElement>('button[title="Show comments"]')
  if (show) return show.click()
  await vi.waitFor(() => expect(menuItem(bar, "All comments")).not.toBeNull())
  menuItem(bar, "All comments")!.click()
}

export async function wholePage(bar: HTMLElement, root: ParentNode = document.querySelector("vitehub-comments")!.shadowRoot!) {
  const trigger = () => root.querySelector<HTMLButtonElement>('[data-slot="comment-page-island-trigger"]')
  if (!tool(bar, "Stop commenting (C)")) tool(bar, "Comment on the page (C)")!.click()
  await vi.waitFor(() => expect(trigger()).not.toBeNull())
  trigger()!.click()
}

/** Types into a composer textarea the way a person does: the value, the caret, then `input`. Vue renders before the next key. */
export async function type(input: HTMLTextAreaElement | HTMLInputElement, text: string) {
  input.value = text
  input.setSelectionRange(text.length, text.length)
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
}

export function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true, ...init }))
}

/** A click of the comment layer at a point of the page, as pointer down and up. */
export async function clickPage(shadow: ShadowRoot, x: number, y: number) {
  await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']"), "comment mode is on").not.toBeNull())
  const layer = shadow.querySelector<HTMLElement>("[data-slot='comment-layer-overlay']")
  layer!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0, clientX: x, clientY: y }))
  layer!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true, button: 0, clientX: x, clientY: y }))
}
