// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { commentsButton, openList, pageTools, press, serveComments, startOverlay, tool, wholePage } from "./overlay-harness.ts"

const author = { id: "ada", name: "Ada Lovelace" }

beforeEach(() => {
  history.replaceState(null, "", "/")
})

afterEach(() => {
  document.body.replaceChildren()
  document.querySelector("vitehub-pill")?.remove()
  document.documentElement.className = ""
  localStorage.clear()
  vi.unstubAllGlobals()
})

it.each(["current", "cached"])("hides All comments to compose a page comment with the %s loader", async (loader) => {
  const { comments } = await serveComments({ identify: () => author })
  await comments.create({ page: location.pathname, anchor: { kind: "page" }, body: "Open one", author })
  const tools = pageTools()
  if (loader === "cached") {
    Reflect.deleteProperty(tools.context, "actions")
    Reflect.deleteProperty(tools.context, "menu")
  }
  const createWindow = tools.context.createWindow.getMockImplementation()!
  tools.context.createWindow.mockImplementationOnce(() => {
    const window = createWindow()
    if (loader === "cached") Reflect.deleteProperty(window, "syncColorScheme")
    return window
  })
  const { shadow, cleanup } = await startOverlay(tools)
  try {
    await vi.waitFor(() => expect(commentsButton(tools.bar)).not.toBeNull())
    if (loader === "cached") {
      const item = () => tools.bar.shadowRoot?.querySelector('[data-slot="legacy-comments-menu"]')
        ?.shadowRoot?.querySelector<HTMLButtonElement>("[data-item=all-comments]")
      await vi.waitFor(() => expect(item()).toBeTruthy())
      item()!.click()
    }
    else await openList(tools.bar)
    await vi.waitFor(() => expect(tools.panel()?.querySelector('[data-slot="comment-panel"]')).toBeTruthy())
    const window = tools.context.createWindow.mock.results[0]?.value
    await wholePage(tools.bar)
    await vi.waitFor(() => expect(shadow.querySelector('textarea[aria-label="Comment"]')).not.toBeNull())
    expect(window?.hide).toHaveBeenCalledOnce()
  }
  finally {
    cleanup?.()
  }
})

it("toggles pin visibility only once while Shift+C is held", async () => {
  await serveComments({ identify: () => author })
  const tools = pageTools()
  const { bar } = tools
  const { cleanup } = await startOverlay(tools)
  try {
    await vi.waitFor(() => expect(commentsButton(bar)).not.toBeNull())
    expect(tool(bar, "Comments are hidden")).toBeNull()
    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(tool(bar, "Comments are hidden")).not.toBeNull())
    press(document.body, "C", { shiftKey: true, repeat: true })
    await Promise.resolve()
    expect(tool(bar, "Comments are hidden")).not.toBeNull()
  }
  finally {
    cleanup?.()
  }
})

it.each([false, true])("handles Shift+C during Highlight (pill folded: %s)", async (folded) => {
  await serveComments({ identify: () => author, storeAttachment: file => `files/${file.name}` })
  const tools = pageTools()
  const { bar, pill } = tools
  const { cleanup } = await startOverlay(tools)
  const pageKey = vi.fn()
  window.addEventListener("keydown", pageKey)
  try {
    await vi.waitFor(() => expect(tool(bar, "Highlight")).not.toBeNull())
    tool(bar, "Highlight")!.click()
    await vi.waitFor(() => expect(document.querySelector("vitehub-marker")).not.toBeNull())
    pill.toggleAttribute("collapsed", folded)

    press(document.body, "C", { shiftKey: true })
    expect(document.querySelector("vitehub-marker")).not.toBeNull()
    expect(pageKey).not.toHaveBeenCalled()

    press(document.body, "Escape")
    await vi.waitFor(() => expect(tool(bar, "Comments are hidden")).not.toBeNull())
  }
  finally {
    window.removeEventListener("keydown", pageKey)
    cleanup?.()
  }
})

it("leaves the letter keys to the page while the pill is folded, in any mode, and takes them first while it is open", async () => {
  await serveComments({ identify: () => author })
  const tools = pageTools()
  const { bar, pill } = tools
  const { cleanup } = await startOverlay(tools)
  let pageKeys = 0
  const pageKey = () => pageKeys++
  window.addEventListener("keydown", pageKey)
  const commentMode = () => document.documentElement.classList.contains("vitehub-comment-mode")
  try {
    await vi.waitFor(() => expect(tool(bar, "Comment on the page (C)")).not.toBeNull())
    pill.setAttribute("collapsed", "")
    press(document.body, "c")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(pageKeys).toBe(1)
    expect(commentMode()).toBe(false)
    expect(tool(bar, "Comment on the page (C)")).not.toBeNull()

    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(tool(bar, "Comments are hidden")).not.toBeNull())
    expect(pageKeys).toBe(1)

    pill.removeAttribute("collapsed")
    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(tool(bar, "Comments are hidden")).toBeNull())
    press(document.body, "c")
    await vi.waitFor(() => expect(commentMode()).toBe(true))
    expect(tool(bar, "Stop commenting (C)")).not.toBeNull()
    expect(pageKeys).toBe(1)

    pill.setAttribute("collapsed", "")
    press(document.body, "c")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(pageKeys).toBe(2)
    expect(commentMode()).toBe(true)
    press(document.body, "Escape")
    await vi.waitFor(() => expect(commentMode()).toBe(false))
  }
  finally {
    window.removeEventListener("keydown", pageKey)
    cleanup?.()
  }
})
