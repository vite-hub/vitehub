// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { defineCommentSubject } from "../src/operations-core/define.ts"
import { readCommentsGuest, saveCommentsGuest } from "../src/client.ts"
import { commentText } from "../src/text.ts"
import { api } from "../src/overlay/api.ts"
import { barActions, clickPage, commentsButton, menuItem, menuItems, openList, pageTools, press, serveComments, startOverlay, tool, type, wholePage } from "./overlay-harness.ts"

import type { CommentsUser, ElementAnchor } from "../src/types.ts"

vi.mock("@vite-hub/realtime/client", () => ({
  connectRealtimeRoom: vi.fn(() => ({ states: () => new Map(), people: () => [], onUpdate: vi.fn(), onChange: vi.fn(), onNotice: vi.fn(), notify: vi.fn(), setLocal: vi.fn(), destroy: vi.fn() })),
}))

const ada = { id: "ada", name: "Ada Lovelace" }
const grace = { id: "grace", name: "Grace Hopper" }
const anchor = { kind: "element", selector: "main > h1", x: 500, y: 500 } satisfies ElementAnchor

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  history.replaceState(null, "", "/pricing")
  document.body.innerHTML = '<main><h1 data-content-field="pricing#title">Pricing</h1><p>Plans</p></main>'
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 200, 40))
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [document.querySelector("h1")!] })
})

afterEach(() => {
  for (const element of document.querySelectorAll("vitehub-comments, vitehub-hosted-comments, vitehub-pill")) element.remove()
  document.documentElement.className = ""
  Reflect.deleteProperty(document, "elementsFromPoint")
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function site(user: CommentsUser | null = ada, options: Parameters<typeof serveComments>[0] = {}, before?: (comments: Awaited<ReturnType<typeof serveComments>>["comments"]) => Promise<unknown>) {
  const server = await serveComments({
    identify: () => user,
    people: { search: async () => [ada, grace], byIds: async ids => [ada, grace].filter(person => ids.includes(person.id)) },
    ...options,
  })
  await before?.(server.comments)
  const tools = pageTools()
  const { shadow, overlay, cleanup } = await startOverlay(tools)
  await vi.waitFor(() => expect(commentsButton(tools.bar)).not.toBeNull())
  return { ...server, ...tools, shadow, overlay, cleanup }
}

async function openThread(surface: string, { shadow, bar, panel }: Pick<Awaited<ReturnType<typeof site>>, "shadow" | "bar" | "panel">) {
  if (surface === "layer") {
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-pin"]')).not.toBeNull())
    shadow.querySelector<HTMLButtonElement>('[data-slot="comment-pin"]')!.click()
    return shadow
  }
  await openList(bar)
  const root = panel()!
  await vi.waitFor(() => expect(root.querySelector('[data-slot="comment-panel-item"]')).not.toBeNull())
  root.querySelector<HTMLButtonElement>('[data-slot="comment-panel-item"]')!.click()
  return root
}

const composer = (root: ParentNode, label: string) => root.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)
const island = (root: ParentNode) => root.querySelector<HTMLElement>('[data-slot="comment-page-island"]')

describe("the Comments overlay on the comment parts", () => {
  it("waits for a Hosted Comments draft before starting the app overlay", async () => {
    const { comments } = await serveComments({ identify: () => ada })
    const { default: startAppOverlay, startHostedOverlay } = await import("../src/overlay/index.ts")
    const hosted = pageTools()
    const stopHosted = startHostedOverlay(hosted.context)
    const root = document.querySelector("vitehub-hosted-comments")!.shadowRoot!
    await vi.waitFor(() => expect(commentsButton(hosted.bar)).not.toBeNull())
    commentsButton(hosted.bar)!.click()
    await vi.waitFor(() => expect(island(root)?.dataset.state).toBe("compose"))
    await vi.waitFor(() => expect(composer(root, "Comment")).not.toBeNull())
    const draft = composer(root, "Comment")!
    await type(draft, "Keep this hosted draft")
    const app = pageTools({ open: true })
    const stopApp = startAppOverlay(app.context)
    onTestFinished(() => {
      stopApp?.()
      stopHosted?.()
    })
    expect(document.querySelector("vitehub-comments")).toBeNull()
    expect(draft.value).toBe("Keep this hosted draft")
    press(draft, "Enter")
    await vi.waitFor(() => expect(document.querySelector("vitehub-comments")).not.toBeNull())
    await vi.waitFor(async () => expect((await comments.list())[1]?.[0]?.messages[0]?.body).toBe("Keep this hosted draft"))
  })

  it("posts text with attachments and Highlight disabled by the session", async () => {
    const { comments } = await serveComments({ identify: () => ada }, { attachments: false })
    const tools = pageTools()
    const { bar } = tools
    const { shadow } = await startOverlay(tools)
    await vi.waitFor(() => expect(commentsButton(bar)).not.toBeNull())
    expect(tool(bar, "Highlight the page and comment (B)")).toBeNull()
    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(island(shadow)?.dataset.state).toBe("compose"))
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    expect(shadow.querySelector('input[type="file"]')).toBeNull()
    await type(composer(shadow, "Comment")!, "Text-only review")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
  })

  it.each(["layer", "panel"])("links stored attachments in the %s", async (surface) => {
    const { shadow, bar, panel } = await site(ada, {}, async (comments) => {
      await comments.create({ page: "/pricing", anchor, body: "Read this file", attachments: ["files/guide.pdf"], author: ada })
    })
    const root = await openThread(surface, { shadow, bar, panel })
    await vi.waitFor(() => expect(root.querySelector('a[href="/_vitehub/comments/attachments/files/guide.pdf"]')).not.toBeNull())
  })

  it("loads the toolbar for a page allowed by a subject-aware policy", async () => {
    const { bar, requests } = await site(ada, { authorize: ({ subject }) => subject?.id === "/pricing" })
    expect(bar.hidden).toBe(false)
    expect(requests.some(request => request.path === "/_vitehub/comments/session?page=%2Fpricing")).toBe(true)
  })

  it.each(["layer", "panel", "island"])("uses thread permissions in the %s even when page permissions differ", async (surface) => {
    let threadId: string | undefined
    const { shadow, bar, panel } = await site(ada, {
      authorize: ({ action, thread }) => action === "read" || Boolean(thread),
    }, async (comments) => {
      threadId = (await comments.create({ page: "/pricing", anchor: surface === "island" ? { kind: "page" } : anchor, body: "Thread grant", author: grace }))[1]!.id
    })
    expect(tool(bar, "Comment on the page (C)")).toBeNull()
    let root: ShadowRoot
    if (surface === "layer") {
      await vi.waitFor(() => expect(shadow.querySelector(`[data-thread-id="${threadId}"]`)).not.toBeNull())
      shadow.querySelector<HTMLButtonElement>('[data-slot="comment-pin"]')!.click()
      root = shadow
    }
    else if (surface === "island") {
      const island = '[data-slot="comment-page-island"]'
      await vi.waitFor(() => expect(shadow.querySelector(island)?.getAttribute("data-state")).toBe("count"))
      shadow.querySelector<HTMLButtonElement>('[data-slot="comment-page-island-trigger"]')!.click()
      const row = await vi.waitFor(() => {
        const button = shadow.querySelector<HTMLButtonElement>(`${island} [data-thread-id="${threadId}"]`)
        expect(button).not.toBeNull()
        return button!
      })
      expect(composer(shadow, "Comment")).toBeNull()
      row.click()
      root = shadow
    }
    else {
      await openList(bar)
      root = panel()!
      await vi.waitFor(() => expect(root.querySelector('[data-slot="comment-panel-item"]')).not.toBeNull())
      expect(composer(root, "Comment")).toBeNull()
      root.querySelector<HTMLButtonElement>('[data-slot="comment-panel-item"]')!.click()
    }
    await vi.waitFor(() => expect(composer(root, "Reply")).not.toBeNull())
    const copy = root.querySelector('button[data-action="copy-prompt"]')
    if (surface === "layer") {
      expect(copy?.getAttribute("aria-label")).toBe("Copy prompt")
      expect(copy?.getAttribute("data-square")).toBe("true")
    }
    else expect(copy?.textContent).toBe("Copy prompt")
    expect(root.querySelector('[aria-label="Resolve"]')).not.toBeNull()
    expect(root.querySelector('[aria-label="Delete"]')).not.toBeNull()
  })

  it.each(["layer", "panel"])("hides thread-denied controls in the %s", async (surface) => {
    const { shadow, bar, panel } = await site(ada, {
      authorize: ({ action, thread }) => action === "read" || !thread,
    }, async (comments) => {
      await comments.create({ page: "/pricing", anchor, body: "Read only thread", author: grace })
    })
    const root = await openThread(surface, { shadow, bar, panel })
    await vi.waitFor(() => expect(root.querySelector('[data-slot="comment-thread"]')).not.toBeNull())
    expect(composer(root, "Reply")).toBeNull()
    expect(root.querySelector('[aria-label="Resolve"]')).toBeNull()
    expect(root.querySelector('[aria-label="Delete"]')).toBeNull()
  })

  it.each(["layer", "panel"])("keeps mention targets through the %s and API", async (surface) => {
    let threadId: string | undefined
    const { shadow, bar, panel, comments } = await site(ada, {
      canMention: ({ person, subject, thread }) => person.id === "grace" && subject?.id === "/pricing" && (threadId ? thread?.id === threadId : !thread),
    })
    let root: ShadowRoot = shadow
    if (surface === "layer") {
      press(document.body, "c")
      await clickPage(shadow, 60, 20)
    }
    else {
      await wholePage(bar)
    }
    await vi.waitFor(() => expect(composer(root, "Comment")).not.toBeNull())
    const input = composer(root, "Comment")!
    await type(input, "@gra")
    await vi.waitFor(() => expect(root.querySelector('[role="option"]')?.textContent).toContain("Grace Hopper"))
    root.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
    await vi.waitFor(() => expect(input.value).toBe("@Grace Hopper "))
    press(input, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    const created = (await comments.list())[1]![0]!
    threadId = created.id
    expect(created.messages[0]!.mentions).toEqual(["grace"])
    root = await openThread(surface, { shadow, bar, panel })
    await vi.waitFor(() => expect(composer(root, "Reply")).not.toBeNull())
    const reply = composer(root, "Reply")!
    await type(reply, "@gra")
    await vi.waitFor(() => expect(root.querySelector('[role="option"]')?.textContent).toContain("Grace Hopper"))
    root.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
    await vi.waitFor(() => expect(reply.value).toBe("@Grace Hopper "))
    press(reply, "Enter")
    await vi.waitFor(async () => expect((await comments.get(created.id))[1]!.messages).toHaveLength(2))
    expect((await comments.get(created.id))[1]!.messages[1]!.mentions).toEqual(["grace"])
  })

  it.each(["layer", "panel reply"])("protects an attachment-only %s draft on exit and navigation", async (surface) => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal("confirm", confirm)
    const { shadow, bar, panel, context } = await site(ada, {}, comments => comments.create({ page: "/pricing", anchor, body: "Open one", author: ada }))
    let root: ShadowRoot
    if (surface === "layer") {
      press(document.body, "c")
      await clickPage(shadow, 60, 20)
      root = shadow
    }
    else {
      await openList(bar)
      root = panel()!
      await vi.waitFor(() => expect(root.querySelector('[data-slot="comment-panel-item"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('[data-slot="comment-panel-item"]')!.click()
    }
    await vi.waitFor(() => expect(root.querySelector('input[type="file"]')).not.toBeNull())
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["image"], "draft.png", { type: "image/png" })] })
    input.dispatchEvent(new Event("change", { bubbles: true }))
    const draftImage = () => root.querySelector('[data-slot="comment-image-stack"] img[alt="draft.png"]')
    await vi.waitFor(() => expect(draftImage()).not.toBeNull())
    const beforeExit = (context.beforeExit.mock.calls as unknown as Array<[() => boolean]>)[0]![0]
    expect(beforeExit()).toBe(false)
    expect(confirm).toHaveBeenCalledOnce()
    confirm.mockClear()
    history.pushState(null, "", "/next")
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    expect(draftImage()).not.toBeNull()
    confirm.mockReturnValue(true)
    history.replaceState(null, "", "/next")
    await vi.waitFor(() => expect(draftImage()).toBeNull())
  })

  it("comments on an element with the overlay's anchor hints and the page context", async () => {
    const { shadow, bar, comments } = await site()
    press(document.body, "c")
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true"))
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(true)
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    const input = composer(shadow, "Comment")!
    await type(input, "Make the title shorter")
    press(input, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    const [thread] = (await comments.list())[1]!
    expect(thread!.messages[0]!.body).toBe("Make the title shorter")
    expect(thread!.subject).toEqual({ kind: "page", id: "/pricing" })
    expect(thread!.anchor).toMatchObject({ kind: "element", field: "pricing#title", label: "h1 Pricing", x: 250, y: 250 })
    expect(thread!.context).toMatchObject({ url: `${location.origin}/pricing`, element: { tag: "h1", name: "Pricing" } })
    await vi.waitFor(() => expect(shadow.querySelector(`[data-slot="comment-pin"][data-thread-id="${thread!.id}"]`)).not.toBeNull())
  })

  it("replies with an @mention, shows the chip, and resolves the thread", async () => {
    let created: { id: string } | undefined
    const { shadow, comments, requests } = await site(ada, {}, async (comments) => {
      created = (await comments.create({ page: "/pricing", anchor, body: "First comment", author: ada }))[1]
    })
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-pin"]')).not.toBeNull())
    shadow.querySelector<HTMLButtonElement>('[data-slot="comment-pin"]')!.click()
    await vi.waitFor(() => expect(composer(shadow, "Reply")).not.toBeNull())
    const input = composer(shadow, "Reply")!
    await type(input, "@gra")
    await vi.waitFor(() => expect(shadow.querySelector('[role="option"]')).not.toBeNull())
    expect(shadow.querySelector('[role="option"]')!.textContent).toContain("Grace Hopper")
    shadow.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
    await vi.waitFor(() => expect(input.value).toBe("@Grace Hopper "))
    await type(input, "@Grace Hopper can you check?")
    press(input, "Enter")
    await vi.waitFor(async () => expect((await comments.get(created!.id))[1]!.messages).toHaveLength(2))
    const reply = (await comments.get(created!.id))[1]!.messages[1]!
    expect(reply).toMatchObject({ body: "@Grace Hopper can you check?", mentions: ["grace"] })
    expect(requests.find(request => request.path.endsWith("/comments") && request.method === "POST")?.body).toMatchObject({ mentions: ["grace"] })
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-mention"]')?.textContent).toBe("@Grace Hopper"))

    shadow.querySelector<HTMLButtonElement>('[aria-label="Resolve"]')!.click()
    await vi.waitFor(async () => expect((await comments.get(created!.id))[1]!.status).toBe("resolved"))
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-pin"]')).toBeNull())
  })

  describe("deleting other people's messages", () => {
    let created: { id: string } | undefined
    const seed = async (comments: Awaited<ReturnType<typeof serveComments>>["comments"]) => {
      created = (await comments.create({ page: "/pricing", anchor, body: "Ada's comment", author: ada }))[1]
      await comments.reply(created!.id, { body: "Grace's reply", author: grace })
    }
    const deletes = (shadow: ShadowRoot) => [...shadow.querySelectorAll('[data-slot="comment-reply"]')].map(reply => reply.querySelector('[aria-label="Delete"]') !== null)
    const open = async (shadow: ShadowRoot) => {
      await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-pin"]')).not.toBeNull())
      shadow.querySelector<HTMLButtonElement>('[data-slot="comment-pin"]')!.click()
      await vi.waitFor(() => expect(shadow.querySelectorAll('[data-slot="comment-reply"]')).toHaveLength(2))
    }

    it("shows a member Delete only on their own reply, since Ada's first message would take Grace's reply with it", async () => {
      const { shadow } = await site(grace, { authorize: ({ action }) => action !== "delete" }, seed)
      await open(shadow)
      expect(deletes(shadow)).toEqual([false, true])
    })

    it("lets a moderator with `delete` delete anyone's message", async () => {
      const { shadow, comments } = await site(ada, { authorize: () => true }, seed)
      await open(shadow)
      await vi.waitFor(() => expect(deletes(shadow)).toEqual([true, true]))
      shadow.querySelectorAll<HTMLButtonElement>('[data-slot="comment-reply"] [aria-label="Delete"]')[1]!.click()
      await vi.waitFor(async () => expect((await comments.get(created!.id))[1]!.messages.map(message => message.body)).toEqual(["Ada's comment"]))
    })
  })

  it("asks a guest for a name before comment mode, then sends it in the guest headers", async () => {
    const { shadow, bar, comments, requests } = await site(null, { authorize: () => true })
    tool(bar, "Comment on the page (C)")!.click()
    await vi.waitFor(() => expect(shadow.querySelector('input[aria-label="Your name"]')).not.toBeNull())
    expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).toBeNull()
    const name = shadow.querySelector<HTMLInputElement>('input[aria-label="Your name"]')!
    await type(name, "  Ana García ")
    name.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).not.toBeNull())
    expect(readCommentsGuest()?.name).toBe("Ana García")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "From a guest")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    const sent = requests.find(request => request.method === "POST" && request.path.endsWith("/threads"))!
    expect(sent.headers.get("x-vitehub-comments-guest-id")).toBe(readCommentsGuest()!.id)
    expect(decodeURIComponent(sent.headers.get("x-vitehub-comments-guest-name")!)).toBe("Ana García")
    expect((await comments.list())[1]![0]!.author).toEqual({ id: `guest:${readCommentsGuest()!.id}`, name: "Ana García", guest: true })
  })

  it("keeps a signed-in person on their account, without guest headers", async () => {
    saveCommentsGuest("Old guest name")
    const { shadow, comments, requests } = await site()
    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    expect(shadow.querySelector('input[aria-label="Your name"]')).toBeNull()
    await type(composer(shadow, "Comment")!, "Signed in")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect((await comments.list())[1]![0]!.author).toEqual(ada)
    const sent = requests.find(request => request.method === "POST" && request.path.endsWith("/threads"))!
    expect(sent.headers.get("x-vitehub-comments-guest-id")).toBe(readCommentsGuest()!.id)
  })

  it("opens the thread of a ?comment=<n> link, also a resolved one", async () => {
    const server = await serveComments({ identify: () => ada })
    const [, first] = await server.comments.create({ page: "/pricing", anchor, body: "First", author: ada })
    const [, second] = await server.comments.create({ page: "/pricing", anchor: { ...anchor, x: 100 }, body: "Second, resolved", author: ada })
    await server.comments.resolve(second!.id, { by: ada })
    history.replaceState(null, "", `/pricing?comment=${second!.n}`)
    const tools = pageTools()
    const { shadow } = await startOverlay(tools)
    await vi.waitFor(() => expect(shadow.querySelector(`[aria-label="Comment ${second!.n}"][data-slot="comment-thread"]`)).not.toBeNull())
    expect(shadow.querySelector('[data-slot="comment-thread"]')!.textContent).toContain("Second, resolved")
    expect(composer(shadow, "Reply")).toBeNull()
    expect(first!.n).not.toBe(second!.n)
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/pricing"))
    expect(shadow.querySelector(`[aria-label="Comment ${second!.n}"][data-slot="comment-thread"]`)).not.toBeNull()
  })

  it("keeps the ?comment=<n> link and the other query in the address until the threads load", async () => {
    const server = await serveComments({ identify: () => ada })
    const [, thread] = await server.comments.create({ page: "/pricing", anchor, body: "Linked", author: ada })
    let answer!: () => void
    const answered = new Promise<void>(resolve => (answer = resolve))
    const list = server.fetch.getMockImplementation()!
    let held = false
    server.fetch.mockImplementation(async (input, init) => {
      if (new URL(String(input), location.href).pathname.endsWith("/threads")) {
        held = true
        await answered
      }
      return await list(input, init)
    })
    history.replaceState(null, "", `/pricing?plan=pro&comment=${thread!.n}#faq`)
    const { shadow } = await startOverlay(pageTools({ linked: true }))
    await vi.waitFor(() => expect(held).toBe(true))
    expect(location.search).toBe(`?plan=pro&comment=${thread!.n}`)
    answer()
    await vi.waitFor(() => expect(shadow.querySelector(`[aria-label="Comment ${thread!.n}"][data-slot="comment-thread"]`)).not.toBeNull())
    await vi.waitFor(() => expect(location.pathname + location.search + location.hash).toBe("/pricing?plan=pro#faq"))
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
  })

  it("clears a thread link opened by a query-only navigation", async () => {
    const server = await serveComments({ identify: () => ada })
    const [, thread] = await server.comments.create({ page: "/pricing", anchor, body: "Linked on this page", author: ada })
    const { shadow } = await startOverlay(pageTools())
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-pin"]')).not.toBeNull())

    history.pushState(null, "", `/pricing?plan=pro&comment=${thread!.n}#faq`)

    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-thread"]')?.textContent).toContain("Linked on this page"))
    await vi.waitFor(() => expect(location.search + location.hash).toBe("?plan=pro#faq"))
  })

  it("uploads files through comments.upload and sends their keys", async () => {
    const stored: Array<{ name: string, type: string, size: number }> = []
    const { shadow, comments, requests } = await site(ada, {
      storeAttachment: (file) => {
        stored.push({ name: file.name, type: file.type, size: file.size })
        return `files/${file.name}`
      },
    })
    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    const file = new File(["png bytes"], "shot.png", { type: "image/png" })
    const picker = shadow.querySelector<HTMLInputElement>('[data-slot="comment-card"] input[type="file"]')!
    Object.defineProperty(picker, "files", { configurable: true, value: [file] })
    picker.dispatchEvent(new Event("change", { bubbles: true }))
    await type(composer(shadow, "Comment")!, "With a screenshot")
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-card"] [data-slot="comment-image-stack"] img[alt="shot.png"]')).not.toBeNull())
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect(stored).toEqual([{ name: "shot.png", type: "image/png", size: 9 }])
    expect(requests.find(request => request.path.endsWith("/attachments"))?.body).toMatchObject({ name: "shot.png", type: "image/png", subject: { kind: "page", id: "/pricing" } })
    expect((await comments.list())[1]![0]!.messages[0]!.attachments).toEqual(["files/shot.png"])
  })

  it("comments and uploads on the subject that the server maps the page to, also after navigation", async () => {
    const { shadow, comments, requests } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3), revision: 2 } : url.pathname === "/pricing" ? { kind: "drop", id: "pricing" } : undefined,
      storeAttachment: file => `files/${file.name}`,
    })
    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    const picker = shadow.querySelector<HTMLInputElement>('[data-slot="comment-card"] input[type="file"]')!
    Object.defineProperty(picker, "files", { configurable: true, value: [new File(["png"], "shot.png", { type: "image/png" })] })
    picker.dispatchEvent(new Event("change", { bubbles: true }))
    await type(composer(shadow, "Comment")!, "On the drop")
    await vi.waitFor(() => expect(shadow.querySelector('[data-slot="comment-card"] [data-slot="comment-image-stack"] img[alt="shot.png"]')).not.toBeNull())
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect((await comments.list())[1]![0]!.subject).toEqual({ kind: "drop", id: "pricing" })
    expect(requests.find(request => request.path.endsWith("/attachments"))?.body).toMatchObject({ subject: { kind: "drop", id: "pricing" } })

    history.pushState(null, "", "/d/abc")
    await vi.waitFor(() => expect(requests.some(request => request.path.includes("subjectKind=drop&subjectId=abc"))).toBe(true))
    history.pushState(null, "", "/plain")
    await vi.waitFor(() => expect(requests.some(request => request.path.includes("subjectKind=page&subjectId=%2Fplain"))).toBe(true))
  })

  it("follows the permissions of the new page after a navigation", async () => {
    const { bar } = await site(ada, { authorize: ({ action, subject }) => action === "read" || subject?.id === "/pricing" })
    await vi.waitFor(() => expect(tool(bar, "Comment on the page (C)")).not.toBeNull())
    history.pushState(null, "", "/docs")
    await vi.waitFor(() => expect(tool(bar, "Comment on the page (C)")).toBeNull())
    press(document.body, "c")
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
    history.pushState(null, "", "/pricing")
    await vi.waitFor(() => expect(tool(bar, "Comment on the page (C)")).not.toBeNull())
  })

  it("starts a thread on the revision that the person saw, when a new one comes out while they type", async () => {
    let latest = 4
    const { bar, shadow, comments } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: () => ({ kind: "drop", id: "pricing", revision: latest }),
    })
    latest = 5
    await wholePage(bar)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    const box = composer(shadow, "Comment")!
    await type(box, "On version 4")
    press(box, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect((await comments.list())[1]![0]).toMatchObject({ subject: { kind: "drop", id: "pricing" }, revision: 4 })
  })

  it("closes the composer on Send, takes the next comment while the first goes out, and keeps a refused one for Retry", async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal("confirm", confirm)
    const { shadow, comments, fetch, context } = await site()
    const served = fetch.getMockImplementation()!
    const held: Array<(answer?: Response) => void> = []
    fetch.mockImplementation(async (input, init = {}) => {
      if (init.method !== "POST" || !String(input).endsWith("/threads")) return await served(input, init)
      const answer = await new Promise<Response | undefined>(resolve => held.push(resolve))
      return answer ?? await served(input, init)
    })
    const pins = () => [...shadow.querySelectorAll<HTMLElement>("[data-slot='comment-pin'][data-thread-id]")]

    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "The first note")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(() => expect(island(shadow)?.querySelector("textarea")?.value).toBe(""))
    await vi.waitFor(() => expect(pins().map(pin => pin.dataset.pending)).toEqual(["true"]))
    await vi.waitFor(() => expect(held).toHaveLength(1))

    await clickPage(shadow, 300, 200)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "The second note")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(() => expect(island(shadow)?.querySelector("textarea")?.value).toBe(""))
    await vi.waitFor(() => expect(pins().map(pin => pin.dataset.pending)).toEqual(["true", "true"]))
    const beforeExit = (context.beforeExit.mock.calls as unknown as Array<[() => boolean]>)[0]![0]
    expect(beforeExit()).toBe(true)
    expect(confirm).not.toHaveBeenCalled()

    held[0]!(Response.json({ error: { code: "COMMENTS_TEST", why: "The page is locked." } }, { status: 422 }))
    await vi.waitFor(() => expect(held).toHaveLength(2))
    held[1]!()
    await vi.waitFor(async () => expect((await comments.list())[1]!.map(thread => thread.messages[0]!.body)).toEqual(["The second note"]))
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-pin'][data-failed='true']")).not.toBeNull())

    shadow.querySelector<HTMLElement>("[data-slot='comment-pin'][data-failed='true']")!.click()
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-thread']:not([data-preview])")?.textContent).toContain("The first note"))
    const thread = shadow.querySelector("[data-slot='comment-thread']:not([data-preview])")!
    expect(thread.textContent).toContain("The page is locked.")
    const retry = [...thread.querySelectorAll("button")].find(button => button.textContent?.trim() === "Retry")!
    retry.click()
    await vi.waitFor(() => expect(held).toHaveLength(3))
    held[2]!()
    await vi.waitFor(async () => expect((await comments.list())[1]!.map(thread => thread.messages[0]!.body).sort()).toEqual(["The first note", "The second note"]))
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-pin'][data-pending], [data-slot='comment-pin'][data-failed]")).toBeNull())
  })

  it("lets the author retry a comment held after a 401", async () => {
    const { shadow, comments, fetch } = await site()
    const served = fetch.getMockImplementation()!
    let signedIn = false
    fetch.mockImplementation(async (input, init = {}) => {
      if (!signedIn && init.method === "POST" && String(input).endsWith("/threads")) {
        return Response.json({ error: { code: "COMMENTS_TEST", why: "Sign in to send." } }, { status: 401 })
      }
      return served(input, init)
    })

    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "Keep this note")
    press(composer(shadow, "Comment")!, "Enter")
    const pin = "[data-slot='comment-pin'][data-pending='true']"
    await vi.waitFor(() => expect(shadow.querySelector(pin)).not.toBeNull())
    shadow.querySelector<HTMLElement>(pin)!.click()
    const retry = () => [...shadow.querySelectorAll("button")].find(button => button.textContent?.trim() === "Retry")
    await vi.waitFor(() => expect(retry()).toBeDefined())
    signedIn = true
    retry()!.click()
    await vi.waitFor(async () => expect((await comments.list())[1]![0]?.messages[0]?.body).toBe("Keep this note"))
  })

  it("keeps comments paused and offers Retry when the session of the new page fails", async () => {
    const session = api.session
    let fail = true
    vi.spyOn(api, "session").mockImplementation(async (page) => {
      if (page === "/d/abc" && fail) return [{ code: "COMMENTS_UNAVAILABLE", why: "The server did not answer." }, undefined] as unknown as Awaited<ReturnType<typeof session>>
      return await session(page)
    })
    const { shadow, comments } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3) } : undefined,
    })
    press(document.body, "c")
    history.pushState(null, "", "/d/abc")
    await vi.waitFor(() => expect(shadow.querySelector(".toast")?.textContent).toContain("Comments are paused"))
    expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).toBeNull()
    fail = false
    const retry = [...shadow.querySelectorAll<HTMLButtonElement>(".toast button")].find(button => button.textContent === "Retry")!
    retry.click()
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).not.toBeNull())
    expect(shadow.querySelector(".toasts .toast")).toBeNull()
    await vi.waitFor(() => expect(shadow.querySelector(".toast")).toBeNull())
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "On abc")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect((await comments.list())[1]![0]!.subject).toEqual({ kind: "drop", id: "abc" })
  })

  it("ignores the Retry of a page the person left, and drops its toast", async () => {
    const session = api.session
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    vi.spyOn(api, "session").mockImplementation(async (page) => {
      if (page === "/d/abc") return [{ code: "COMMENTS_UNAVAILABLE", why: "The server did not answer." }, undefined] as unknown as Awaited<ReturnType<typeof session>>
      if (page === "/d/next") await held
      return await session(page)
    })
    const { shadow } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3) } : undefined,
    })
    press(document.body, "c")
    history.pushState(null, "", "/d/abc")
    await vi.waitFor(() => expect(shadow.querySelector(".toast")?.textContent).toContain("Comments are paused"))
    const retry = [...shadow.querySelectorAll<HTMLButtonElement>(".toast button")].find(button => button.textContent === "Retry")!
    history.pushState(null, "", "/d/next")
    await vi.waitFor(() => expect(vi.mocked(api.session)).toHaveBeenCalledWith("/d/next"))
    await vi.waitFor(() => expect(shadow.querySelector(".toast")).toBeNull())
    retry.click()
    const calls = vi.mocked(api.session).mock.calls.length
    release()
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).not.toBeNull())
    expect(vi.mocked(api.session).mock.calls.length).toBe(calls)
  })

  it("uses only the answer of the latest navigation", async () => {
    const session = api.session
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    vi.spyOn(api, "session").mockImplementation(async (page) => {
      if (page === "/d/abc" && calls++ === 0) {
        await held
        const [error, answer] = await session(page)
        return (error ? [error, undefined] : [undefined, { ...answer, subject: { kind: "drop", id: "stale" } }]) as Awaited<ReturnType<typeof session>>
      }
      return await session(page)
    })
    const { requests } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3) } : undefined,
    })
    for (const path of ["/d/abc", "/d/other", "/d/abc"]) {
      const before = vi.mocked(api.session).mock.calls.length
      history.pushState(null, "", path)
      await vi.waitFor(() => expect(vi.mocked(api.session).mock.calls.length).toBe(before + 1))
    }
    await vi.waitFor(() => expect(requests.some(request => request.path.includes("subjectKind=drop&subjectId=abc"))).toBe(true))
    release()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(requests.some(request => request.path.includes("subjectId=stale"))).toBe(false)
  })

  it("discards the draft after the person agrees, also when the new page has the same subject", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true))
    const { shadow } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: () => ({ kind: "drop", id: "one" }),
    })
    press(document.body, "c")
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "Half a thought")
    history.pushState(null, "", "/pricing/annual")
    await vi.waitFor(() => expect(window.confirm).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).not.toBeNull())
    expect(island(shadow)?.querySelector("textarea")?.value).toBe("")
  })

  it("lets the Comment button turn comment mode off while the subject of the new page loads", async () => {
    let answer!: () => void
    const answered = new Promise<void>((resolve) => { answer = resolve })
    const session = api.session
    vi.spyOn(api, "session").mockImplementation(async (page) => {
      if (page === "/d/abc") await answered
      return await session(page)
    })
    const { bar, shadow } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3) } : undefined,
    })
    press(document.body, "c")
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true"))
    history.pushState(null, "", "/d/abc")
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).toBeNull())
    expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true")
    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("false"))
    answer()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).toBeNull()
  })

  it("starts no comment and lists no threads until the server names the subject of the new page", async () => {
    let answer!: () => void
    const answered = new Promise<void>((resolve) => { answer = resolve })
    const session = api.session
    vi.spyOn(api, "session").mockImplementation(async (page) => {
      if (page === "/d/abc") await answered
      return await session(page)
    })
    const { shadow, comments, requests } = await site(ada, {
      subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
      page: ({ url }) => url.pathname.startsWith("/d/") ? { kind: "drop", id: url.pathname.slice(3) } : undefined,
    })
    press(document.body, "c")
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).not.toBeNull())
    history.pushState(null, "", "/d/abc")
    await vi.waitFor(() => expect(shadow.querySelector("[data-slot='comment-layer-overlay']")).toBeNull())
    press(document.querySelector("h1")!, "Enter")
    press(document.body, "c")
    press(document.body, "c")
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(composer(shadow, "Comment")).toBeNull()
    answer()
    await clickPage(shadow, 60, 20)
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "On abc")
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(composer(shadow, "Comment")!.value).toBe("On abc")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    expect((await comments.list())[1]![0]!.subject).toEqual({ kind: "drop", id: "abc" })
    expect(requests.some(request => request.path.includes("subjectId=%2Fd%2Fabc"))).toBe(false)
  })

  it("lists the page's threads in the pill's window with Open and Resolved", async () => {
    const server = await serveComments({ identify: () => ada })
    await server.comments.create({ page: "/pricing", anchor, body: "Open one", author: ada })
    const [, done] = await server.comments.create({ page: "/pricing", anchor, body: "Done one", author: ada })
    await server.comments.resolve(done!.id, { by: ada })
    const tools = pageTools()
    const { shadow } = await startOverlay(tools)
    await vi.waitFor(() => expect(commentsButton(tools.bar)?.getAttribute("aria-label")).toBe("Comments, 1 open"))
    await openList(tools.bar)
    const panel = tools.panel()!
    await vi.waitFor(() => expect(panel.querySelectorAll('[data-slot="comment-panel-item"]')).toHaveLength(1))
    expect(panel.textContent).toContain("Open one")
    panel.querySelector<HTMLButtonElement>('[data-slot="comment-panel-filter"][data-state="off"]')!.click()
    await vi.waitFor(() => expect(panel.textContent).toContain("Done one"))
    await vi.waitFor(() => expect(shadow.querySelectorAll('[data-slot="comment-pin"][data-status="resolved"]')).toHaveLength(1))
  })

  it("shows the Sign in with GitHub prompt to a person who may not read, once they open the tool", async () => {
    await serveComments({ identify: () => null, authorize: () => false })
    const tools = pageTools({ open: true })
    const { shadow } = await startOverlay(tools)
    await vi.waitFor(() => expect(shadow.querySelector(".toast")).not.toBeNull())
    expect(tools.bar.hidden).toBe(true)
    expect(shadow.querySelector(".toast")!.textContent).toContain("Comments are only for the site's team")
  })
})

describe("the Comments segment, as in Drop", () => {
  it("asks a guest's name, then lets them comment on the whole page from the island", async () => {
    const { bar, shadow, comments } = await site(null, { authorize: () => true })
    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(shadow.querySelector('input[aria-label="Your name"]')).not.toBeNull())
    expect(island(shadow)?.dataset.state).toBe("none")
    const name = shadow.querySelector<HTMLInputElement>('input[aria-label="Your name"]')!
    await type(name, "Ana García")
    name.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(island(shadow)?.dataset.state).toBe("compose"))
    await vi.waitFor(() => expect(composer(shadow, "Comment")).not.toBeNull())
    await type(composer(shadow, "Comment")!, "About the whole page")
    press(composer(shadow, "Comment")!, "Enter")
    await vi.waitFor(async () => expect((await comments.list())[1]).toHaveLength(1))
    const thread = (await comments.list())[1]![0]!
    expect(thread.anchor.kind).toBe("page")
    expect(thread.author).toEqual({ id: `guest:${readCommentsGuest()!.id}`, name: "Ana García", guest: true })
  })

  it("turns comment mode on, keeps the Comments label, shows the whole-page island, and leaves it from Comments", async () => {
    const { bar, shadow } = await site(ada, {}, comments => comments.create({ page: "/pricing", anchor, body: "Open one", author: ada }))
    await vi.waitFor(() => expect(commentsButton(bar)?.getAttribute("aria-label")).toBe("Comments, 1 open"))
    expect(commentsButton(bar)!.textContent).toBe("Comments")
    expect(island(shadow)?.dataset.state).toBe("none")

    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true"))
    expect(commentsButton(bar)!.querySelector("[data-slot=label]")?.textContent).toBe("Comments")
    expect(commentsButton(bar)!.querySelector(".count")).toBeNull()
    const eye = () => commentsButton(bar)!.previousElementSibling as HTMLButtonElement
    expect(eye().getAttribute("aria-label")).toBe("Hide comments")
    eye().click()
    await vi.waitFor(() => expect(eye().getAttribute("aria-label")).toBe("Show comments"))
    expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true")
    eye().click()
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(true)
    expect(tool(bar, "Comment on the whole page")).toBeNull()
    await vi.waitFor(() => expect(island(shadow)?.dataset.state).toBe("compose"))

    await vi.waitFor(() => expect(shadow.activeElement).toBe(composer(shadow, "Comment")))
    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(island(shadow)?.dataset.state).toBe("none"))
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
    expect(commentsButton(bar)!.textContent).toBe("Comments")
  })

  it("turns comment mode on at once when a ?vitehub=comments link picked the tool", async () => {
    await serveComments({ identify: () => ada })
    const tools = pageTools({ linked: true })
    await startOverlay(tools)
    await vi.waitFor(() => expect(commentsButton(tools.bar)?.getAttribute("aria-pressed")).toBe("true"))
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(true)
    expect(tools.context.createWindow).not.toHaveBeenCalled()
  })

  it("opens the list, as a tool restored from an earlier page does, without comment mode", async () => {
    await serveComments({ identify: () => ada })
    const tools = pageTools({ open: true })
    await startOverlay(tools)
    await vi.waitFor(() => expect(tools.context.createWindow).toHaveBeenCalled())
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
  })

  it("opens the list for a reader that a ?vitehub=comments link brought", async () => {
    await serveComments({ identify: () => ada, authorize: ({ action }) => action === "read" })
    const tools = pageTools({ linked: true })
    await startOverlay(tools)
    await vi.waitFor(() => expect(tools.context.createWindow).toHaveBeenCalled())
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
  })

  it("hides and shows comments with Shift+C, and keeps plain c for comment mode", async () => {
    const { bar, shadow } = await site(ada, {}, comments => comments.create({ page: "/pricing", anchor, body: "Open one", author: ada }))
    const eye = () => commentsButton(bar)?.parentElement?.querySelector<HTMLButtonElement>("button.eye")
    await vi.waitFor(() => expect(menuItem(bar, "Hide comments")?.textContent).toBe("Hide commentsShift+C"))
    expect(eye()).toBeNull()

    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(menuItem(bar, "Show comments")).not.toBeNull())
    expect(eye()).toBeNull()
    expect(shadow.querySelector(".toast")!.textContent).toBe("Comments hidden. Press Shift+C to show them.")
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)

    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(eye()).toBeNull())
    await vi.waitFor(() => expect(shadow.querySelector(".toast:not([inert])")).toBeNull())

    press(document.body, "c")
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true"))
    press(document.body, "C", { shiftKey: true })
    await vi.waitFor(() => expect(eye()).not.toBeNull())
    expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true")

    eye()!.click()
    await vi.waitFor(() => expect(eye()?.getAttribute("aria-label")).toBe("Hide comments"))
  })

  it("starts with Comments on the bar and Copy prompt in the menu", async () => {
    const { bar } = await site(ada, {}, comments => comments.create({ page: "/pricing", anchor, body: "Open one", author: ada }))
    const menu = ["Copy prompt", "HighlightB", "Hide commentsShift+C", "All comments", "Customize pill…"]
    await vi.waitFor(() => expect(barActions(bar)).toEqual(["Comments, 1 open"]))
    await vi.waitFor(() => expect(menuItems(bar)).toEqual(menu))

    commentsButton(bar)!.click()
    await vi.waitFor(() => expect(commentsButton(bar)!.getAttribute("aria-pressed")).toBe("true"))
    expect(barActions(bar)).toEqual(["Comments, 1 open"])
    expect(menuItems(bar)).toEqual(menu)
  })

  it("leaves the items about comments out of the menu on a page without comments", async () => {
    const { bar } = await site(ada)
    await vi.waitFor(() => expect(commentsButton(bar)).not.toBeNull())
    await vi.waitFor(() => expect(menuItems(bar)).toEqual(["HighlightB", "Customize pill…"]))
  })

  it("opens the list from Comments for a person who may only read", async () => {
    const { bar } = await site(ada, { authorize: ({ action }) => action === "read" }, comments => comments.create({ page: "/pricing", anchor, body: "Open one", author: grace }))
    await vi.waitFor(() => expect(tool(bar, "Show comments")).not.toBeNull())
    expect(tool(bar, "Comment on the page (C)")).toBeNull()
    expect(menuItem(bar, "Highlight")).toBeNull()
    expect(commentsButton(bar)!.getAttribute("aria-expanded")).toBe("false")
  })

  it("reuses text ranges on hover and drops highlights after removal or selector changes", async () => {
    class FakeHighlight {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
      get size() {
        return this.ranges.length
      }
    }
    const highlightsMap = new Map<string, FakeHighlight>()
    const origCSS = globalThis.CSS
    vi.stubGlobal("Highlight", FakeHighlight)
    vi.stubGlobal("CSS", { escape: origCSS?.escape?.bind(origCSS) ?? ((value: string) => value), highlights: highlightsMap })

    document.body.innerHTML = '<main><p id="p1">First pricing paragraph</p><p id="p2">Second plans paragraph</p></main>'
    const { shadow } = await site(ada, {}, async (comments) => {
      await comments.create({ page: "/pricing", anchor: { kind: "text", selector: "#p1", exact: "pricing", prefix: "First ", suffix: " paragraph" }, body: "One", author: ada })
      await comments.create({ page: "/pricing", anchor: { kind: "text", selector: "#p2", exact: "plans", prefix: "Second ", suffix: " paragraph" }, body: "Two", author: ada })
    })

    await vi.waitFor(() => expect(highlightsMap.get("vh-comment")?.size).toBe(2))
    const pins = [...shadow.querySelectorAll<HTMLButtonElement>('[data-slot="comment-pin"]')]
    expect(pins).toHaveLength(2)

    const locatorSpy = vi.spyOn(commentText, "locator")
    pins[0]!.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }))
    await vi.waitFor(() => expect(highlightsMap.get("vh-comment-active")?.size).toBe(1))
    expect(highlightsMap.get("vh-comment")?.size).toBe(1)

    pins[0]!.dispatchEvent(new MouseEvent("pointerleave", { bubbles: true }))
    await vi.waitFor(() => expect(highlightsMap.get("vh-comment-active")?.size).toBe(0))
    expect(highlightsMap.get("vh-comment")?.size).toBe(2)
    expect(locatorSpy).not.toHaveBeenCalled()

    pins[0]!.click()
    await vi.waitFor(() => expect(highlightsMap.get("vh-comment-active")?.size).toBe(1))
    expect(highlightsMap.get("vh-comment")?.size).toBe(1)

    document.getElementById("p1")!.remove()
    pins[1]!.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }))
    await vi.waitFor(() => expect(highlightsMap.get("vh-comment-active")?.ranges.every(range => range.startContainer.isConnected)).toBe(true))
    expect(highlightsMap.get("vh-comment-active")?.size).toBe(1)
    expect(highlightsMap.get("vh-comment")?.size).toBe(0)

    document.getElementById("p2")!.id = "renamed"
    await vi.waitFor(() => expect(highlightsMap.get("vh-comment-active")?.size).toBe(0))
    expect(highlightsMap.get("vh-comment")?.size).toBe(0)
  })
})
