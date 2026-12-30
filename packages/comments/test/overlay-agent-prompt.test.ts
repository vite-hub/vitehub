// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"
import { installViteHubSiteVisitor } from "@vite-hub/internal/runtime/page-tools"

import { commentsAgentPrompt, commentsPagePrompt } from "../src/client.ts"
import { commentsRoleAllows, defineCommentSubject } from "../src/operations-core/define.ts"
import { commentsOperations } from "../src/operations-core/operations.ts"
import { actionButton, commentsButton, openList, pageTools, serveComments, startOverlay } from "./overlay-harness.ts"
import { outcome } from "./harness.ts"

import type { ViteHubSiteVisitor } from "@vite-hub/internal/runtime/page-tools"
import type { DefineCommentsOptions } from "../src/types.ts"

vi.mock("@vite-hub/realtime/client", () => ({
  connectRealtimeRoom: vi.fn(() => ({ states: () => new Map(), people: () => [], onUpdate: vi.fn(), onChange: vi.fn(), onNotice: vi.fn(), notify: vi.fn(), setLocal: vi.fn(), destroy: vi.fn() })),
}))

const project = { id: "app-1", teamId: "team-1", url: "https://app.example.com/portal" }
const mcp = "https://console.vitehub.dev/mcp/account"
const member: ViteHubSiteVisitor = { id: "console-ada", name: "Ada", roles: ["console", "comments-write"], kind: "member", commentsAgent: { project, resolve: true } }
const guest: ViteHubSiteVisitor = { id: "guest-bob", name: "Bob", roles: ["comments-write"], kind: "guest" }
const anchor = { kind: "element", selector: "main > h1", x: 500, y: 500 } as const

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, "", "/pricing")
  document.body.innerHTML = "<main><h1>Pricing</h1></main>"
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 200, 40))
})

afterEach(() => {
  for (const element of document.querySelectorAll("vitehub-comments, vitehub-pill")) element.remove()
  installViteHubSiteVisitor(async () => undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function site(visitor: ViteHubSiteVisitor, openThreads: number, { resolvedThreads = 0, authorize }: { resolvedThreads?: number, authorize?: DefineCommentsOptions["authorize"] } = {}) {
  installViteHubSiteVisitor(async () => visitor)
  const subject = { kind: "drop", id: "42" }
  const server = await serveComments({
    authorize,
    subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
    page: ({ url }) => url.pathname === "/pricing" ? subject : undefined,
  })
  const ids: string[] = []
  for (let index = 0; index < openThreads + resolvedThreads; index++) {
    const author = { id: "grace", name: "Grace" }
    const [, thread] = await server.comments.create({ subject, anchor, body: `Fix ${index}`, author })
    if (index >= openThreads) {
      const [resolveError, resolved] = await server.comments.resolve(thread!.id, { by: author })
      expect(resolveError).toBeUndefined()
      const now = vi.spyOn(Date, "now").mockReturnValue(resolved!.resolvedAt! + 1)
      try {
        const [error] = await server.comments.reply(thread!.id, { body: "Still needs work", author }, { allowResolved: true })
        expect(error).toBeUndefined()
      }
      finally {
        now.mockRestore()
      }
    }
    ids.push(thread!.id)
  }
  localStorage.setItem("vitehub-pill-layout", JSON.stringify({ bar: { "comments.prompt": true } }))
  const tools = pageTools()
  await startOverlay(tools)
  await vi.waitFor(() => expect(commentsButton(tools.bar)).not.toBeNull())
  return { ...tools, ids, server }
}

function clipboard() {
  const writeText = vi.fn(async (_text: string) => undefined)
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })
  return writeText
}

async function listed(tools: Awaited<ReturnType<typeof site>>) {
  await openList(tools.bar)
  await vi.waitFor(() => expect(tools.panel()?.querySelector('[data-slot="comment-panel-item"]')).toBeTruthy())
  return tools.panel()!
}

async function openedThread(tools: Awaited<ReturnType<typeof site>>) {
  const panel = await listed(tools)
  panel.querySelector<HTMLButtonElement>('[data-slot="comment-panel-item"]')!.click()
  await vi.waitFor(() => expect(panel.querySelector('[data-slot="comment-thread-actions"]')).toBeTruthy())
  return panel.querySelector<HTMLElement>('[data-slot="comment-thread-actions"]')!
}

describe("Copy prompt on a thread", () => {
  it("copies just a link when a Site access role lets the member read but the MCP caller cannot", async () => {
    const writeText = clipboard()
    const tools = await site(member, 1, { authorize: ({ user, action }) => commentsRoleAllows(user, action) })
    const registry = createOperationRegistry([{ operations: commentsOperations }])
    expect(outcome(await registry.call("comments.get", { threadId: tools.ids[0] }, { app: {
      access: { mode: "auth", sections: "all" },
      user: { id: member.id, name: member.name, email: "ada@example.com" },
    }, caller: "http" }))).toEqual({ ok: true, output: null })
    const actions = await openedThread(tools)
    actions.querySelector<HTMLButtonElement>('button[data-action="copy-prompt"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const prompt = writeText.mock.calls[0]![0]
    expect(prompt).toBe(`${location.origin}/pricing?comment=1`)
  })

  it("copies one thread reference without its contents", async () => {
    const writeText = clipboard()
    const tools = await site(member, 1)
    const actions = await openedThread(tools)
    expect(actions.textContent).toBe("Copy prompt")
    expect(actions.querySelector("a")).toBeNull()
    actions.querySelector<HTMLButtonElement>('button[data-action="copy-prompt"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const prompt = writeText.mock.calls[0]![0]
    expect(prompt).toBe(`${location.origin}/pricing?comment=1`)
  })

  it("copies just a link for a guest", async () => {
    const writeText = clipboard()
    const tools = await site(guest, 1)
    const actions = await openedThread(tools)
    actions.querySelector<HTMLButtonElement>('button[data-action="copy-prompt"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const prompt = writeText.mock.calls[0]![0]
    expect(prompt).toBe(`${location.origin}/pricing?comment=1`)
  })
})

describe("Copy prompt in the panel header", () => {
  it("copies the same open threads as the pill and skips a resolved thread with a later reply", async () => {
    const writeText = clipboard()
    const tools = await site(member, 2, { resolvedThreads: 1 })
    const panel = await listed(tools)
    const actions = panel.querySelector('[data-slot="comment-panel-actions"]')!
    await vi.waitFor(() => expect(actions.querySelector('button[data-action="copy-page-prompt"]')?.textContent).toBe("Copy prompt"))
    expect([...actions.children].map(child => child.getAttribute("data-action"))).toEqual(["copy-page-prompt"])
    actions.querySelector<HTMLButtonElement>('button[data-action="copy-page-prompt"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    actionButton(tools.bar, "prompt")!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    const [[prompt], [pillPrompt]] = writeText.mock.calls
    expect(prompt).toBe(pillPrompt)
    expect(new URL(prompt).searchParams.getAll("comment").sort()).toEqual(["1", "2"])
    await vi.waitFor(() => expect(actions.querySelector('button[data-action="copy-page-prompt"]')?.textContent).toBe("Copied"))
    expect(prompt).not.toMatch(/Fix [01]/)
    expect(prompt).not.toContain("Still needs work")
  })

  it("is not there while the page has no open threads", async () => {
    const tools = await site(member, 0, { resolvedThreads: 1 })
    await openList(tools.bar)
    await vi.waitFor(() => expect(tools.panel()?.querySelector('[data-slot="comment-panel-empty"]')).toBeTruthy())
    expect(tools.panel()!.querySelector('[data-action="copy-page-prompt"]')).toBeNull()
  })

  it("hides panel and pill prompts while the next page is loading", async () => {
    const writeText = clipboard()
    const tools = await site(member, 1)
    await listed(tools)
    const actions = () => tools.panel()?.querySelector('[data-slot="comment-panel-actions"]')
    await vi.waitFor(() => expect(actions()?.querySelector('[data-action="copy-page-prompt"]')).toBeTruthy())
    const pillPrompt = () => actionButton(tools.bar, "prompt")
    await vi.waitFor(() => expect(pillPrompt()).not.toBeNull())
    const previous = pillPrompt()!
    const fetchComments = tools.server.fetch.getMockImplementation()!
    let endSession = () => {}
    const session = new Promise<void>((resolve) => { endSession = resolve })
    let loading = false
    tools.server.fetch.mockImplementation(async (input, init) => {
      if (String(input).includes("/session")) {
        loading = true
        await session
      }
      return fetchComments(input, init)
    })
    try {
      history.pushState(null, "", "/details")
      await vi.waitFor(() => expect(loading).toBe(true))
      await vi.waitFor(() => expect(actions()).toBeFalsy())
      expect(pillPrompt()).toBeNull()
      previous.click()
      expect(writeText).not.toHaveBeenCalled()
    }
    finally {
      endSession()
    }
    await vi.waitFor(() => expect(tools.panel()?.querySelector('[data-slot="comment-panel-empty"]')).toBeTruthy())
    expect(actions()?.querySelector('[data-action="copy-page-prompt"]')).toBeFalsy()
    expect(pillPrompt()).toBeNull()
  })
})

describe("Copy prompt in the pill", () => {
  const pagePrompt = (bar: HTMLElement) => actionButton(bar, "prompt")

  it("copies the open thread numbers, including mapped subjects and their replies", async () => {
    const writeText = clipboard()
    const { bar, ids, server } = await site({ ...member, commentsAgent: { project: { ...project, name: "Acme Docs" }, resolve: true } }, 2, { resolvedThreads: 1 })
    const [error] = await server.comments.reply(ids[0]!, { body: "Also on a tablet", author: { id: "grace", name: "Grace" } })
    expect(error).toBeUndefined()
    await vi.waitFor(() => expect(pagePrompt(bar)?.textContent).toBe("Copy prompt"))
    pagePrompt(bar)!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const prompt = writeText.mock.calls[0]![0]
    expect(prompt).toContain("http://localhost:3000/pricing")
    expect(prompt).not.toMatch(/Acme Docs|Also on a tablet/)
    expect(new URL(prompt).searchParams.getAll("comment").sort()).toEqual(["1", "2"])
    await vi.waitFor(() => expect(pagePrompt(bar)?.textContent).toBe("Copied"))
  })

  it("copies just the open thread URL for a guest", async () => {
    const writeText = clipboard()
    const { bar } = await site(guest, 1)
    await vi.waitFor(() => expect(pagePrompt(bar)).not.toBeNull())
    pagePrompt(bar)!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    expect(writeText.mock.calls[0]![0]).toBe(`${location.origin}/pricing?comment=1`)
    expect(writeText.mock.calls[0]![0]).not.toContain("ViteHub MCP")
  })

  it("is not there while the page has no open threads", async () => {
    const { bar } = await site(member, 0, { resolvedThreads: 1 })
    await vi.waitFor(() => expect(commentsButton(bar)?.textContent).toBe("Comments"))
    expect(pagePrompt(bar)).toBeNull()
  })
})

describe("commentsAgentPrompt()", () => {
  const thread = {
    id: "thread-1",
    anchor,
    revision: 4,
    messages: [{ author: "Max", body: "The title wraps on a phone." }, { author: "Ada", body: "Also on a tablet." }],
    files: ["https://app.example.com/_vitehub/comments/files/f_1"],
  }
  const agent = { mcp, project, resolve: true }

  it("keeps the route and selection without copying the conversation or files", () => {
    const url = "https://app.example.com/portal/pricing?tab=pro#plans"
    const numbered = { ...thread, n: 7 }
    expect(commentsAgentPrompt({ url, threads: [numbered], agent })).toBe("https://app.example.com/portal/pricing?tab=pro&comment=7#plans")
    expect(commentsPagePrompt({ url, threads: [thread] })).toBe(url)
    expect(commentsPagePrompt({ url, threads: [numbered, { ...thread, n: 9 }] })).toBe("https://app.example.com/portal/pricing?tab=pro&comment=7&comment=9#plans")
  })
})
