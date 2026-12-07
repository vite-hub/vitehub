import { mountViteHubPageActions } from "@vite-hub/internal/runtime/page-actions"
import { H3 } from "h3"
import { expect, vi } from "vitest"

import { createCommentsHandler } from "../src/runtime/handler.ts"
import { createComments } from "./harness.ts"

import type { ViteHubPageAction, ViteHubPageMenuItem } from "@vite-hub/internal/runtime/page-tools-loader"
import type { CommentsHandlerOptions } from "../src/runtime/handler.ts"
import type { DefineCommentsOptions } from "../src/types.ts"

export interface SentRequest {
  method: string
  path: string
  headers: Headers
  body: unknown
}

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

export function pageTools(options: { open?: boolean, linked?: boolean } = {}) {
  const pill = document.createElement("vitehub-pill")
  const bar = document.createElement("vitehub-tool")
  bar.slot = "comments"
  pill.append(bar)
  document.documentElement.append(pill)
  const actionsBar = document.createElement("vitehub-actions")
  const menu = document.createElement("vitehub-account")
  pill.prepend(actionsBar)
  pill.append(menu)
  let windowBody: HTMLElement | undefined
  const controller = new AbortController()
  let actions: readonly ViteHubPageAction[] = []
  let menuActions: readonly ViteHubPageAction[] = []
  const pillActions = mountViteHubPageActions({ bar: actionsBar, menu, pill, storage: "vitehub-pill-layout", actions: () => [...actions, ...menuActions].map(action => ({ ...action, id: `comments.${action.id}` })), signal: controller.signal })
  const context = {
    tool: { id: "comments", label: "Comments", icon: "i-lucide-message-square-text", script: "/overlay.js" },
    bar,
    signal: controller.signal,
    open: options.open ?? options.linked ?? false,
    linked: options.linked ?? false,
    exit: vi.fn(),
    onOpen: vi.fn(),
    beforeExit: vi.fn(),
    notice: vi.fn(),
    openTool: vi.fn(async () => false),
    actions: vi.fn((next: readonly ViteHubPageAction[]) => {
      actions = next
      pillActions.update()
    }),
    menu: vi.fn((entries: readonly ViteHubPageMenuItem[]) => {
      menuActions = entries.map(({ checked, ...entry }) => ({ ...entry, ...(checked === undefined ? {} : { pressed: checked }) }))
      pillActions.update()
    }),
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
  const items = bar.parentElement?.querySelector("vitehub-account")?.shadowRoot?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? []
  return [...items].find(item => item.textContent.startsWith(label)) ?? null
}

export function actionButton(bar: HTMLElement, id: string): HTMLButtonElement | null {
  return bar.parentElement?.querySelector("vitehub-actions")?.shadowRoot?.querySelector<HTMLButtonElement>(`button[data-action="comments.${id}"]`) ?? null
}

export function tool(bar: HTMLElement, title: string): HTMLButtonElement | null {
  return bar.parentElement?.querySelector("vitehub-actions")?.shadowRoot?.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)
    ?? bar.shadowRoot?.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)
    ?? menuItem(bar, title)
}

export function barActions(bar: HTMLElement): string[] {
  const buttons = bar.parentElement?.querySelector("vitehub-actions")?.shadowRoot?.querySelectorAll<HTMLButtonElement>("button[data-action]") ?? []
  return [...buttons].map(button => button.getAttribute("aria-label") ?? button.textContent)
}

export function menuItems(bar: HTMLElement): string[] {
  const items = bar.parentElement?.querySelector("vitehub-account")?.shadowRoot?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]") ?? []
  return [...items].map(item => item.textContent)
}

export function commentsButton(bar: HTMLElement): HTMLButtonElement | null {
  return actionButton(bar, "comments") ?? bar.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label^="Comments"]') ?? null
}

export async function openList(bar: HTMLElement) {
  const show = actionButton(bar, "comments")
  if (show?.title === "Show comments") return show.click()
  await vi.waitFor(() => expect(menuItem(bar, "All comments")).not.toBeNull())
  menuItem(bar, "All comments")!.click()
}

export async function wholePage(bar: HTMLElement, root: ParentNode = document.querySelector("vitehub-comments")!.shadowRoot!) {
  const trigger = () => root.querySelector<HTMLButtonElement>('[data-slot="comment-page-island-trigger"]')
  if (!tool(bar, "Stop commenting (C)")) tool(bar, "Comment on the page (C)")!.click()
  await vi.waitFor(() => expect(trigger()).not.toBeNull())
  trigger()!.click()
}

export async function type(input: HTMLTextAreaElement | HTMLInputElement, text: string) {
  input.value = text
  input.setSelectionRange(text.length, text.length)
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
}

export function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true, ...init }))
}

export async function clickPage(shadow: ShadowRoot, x: number, y: number) {
  await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']"), "comment mode is on").not.toBeNull())
  const layer = shadow.querySelector<HTMLElement>("[data-slot='comment-layer-overlay']")
  layer!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0, clientX: x, clientY: y }))
  layer!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true, button: 0, clientX: x, clientY: y }))
}
