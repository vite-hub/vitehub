import { afterEach, describe, expect, it } from "vitest"

import clientRequestPlugin from "@vite-hub/internal/runtime/client-request-plugin"
import { installViteHubSiteVisitor } from "@vite-hub/internal/runtime/page-tools"
import { installRequestStandardContext } from "@vite-hub/runtime/internal/h3"

import { defineComments } from "../src/index.ts"
import { resolveCommentsIdentity, resolveCommentsPage } from "../src/runtime/session.ts"

import type { CommentsRequestEvent } from "../src/types.ts"

const ada = { id: "console-ada", name: "Ada", roles: ["console", "comments-write"], kind: "member" as const }
const request = () => {
  const req = new Request("https://docs.example.com/guide")
  installRequestStandardContext(req)
  return req as Request & CommentsRequestEvent
}

afterEach(() => {
  installViteHubSiteVisitor(async () => undefined)
})

describe("the user of a Comments request", () => {
  it.each([null, undefined])("keeps a visitor that identify returns %s for anonymous, even with a Site access cookie", async (identity) => {
    installViteHubSiteVisitor(async () => ada)
    const comments = defineComments({ identify: () => identity })
    expect((await resolveCommentsIdentity(comments, request())).user).toBeNull()
  })

  it.each([null, { id: "app-user", role: "editor" }])("adds signed page permissions alongside identify returning %j", async (appUser) => {
    installViteHubSiteVisitor(async () => ada)
    const comments = defineComments({
      siteAccess: "members",
      identify: () => appUser,
      authorize: ({ console, user, subject }) => subject?.kind === "document" ? user?.role === "editor" : console === true && subject?.id !== "/private",
    })
    const { user, gate } = await resolveCommentsIdentity(comments, request())
    expect(user).toEqual(appUser ?? { id: "site-access:console-ada", name: "Ada" })
    const subject = { kind: "page", id: "/pricing" }
    expect(await comments.can({ user, action: "write", subject }, gate)).toBe(true)
    expect(await comments.can({ user, action: "resolve", subject }, gate)).toBe(false)
    expect(await comments.can({ user, action: "read", subject: { ...subject, id: "/private" } }, gate)).toBe(false)
    expect(await comments.can({ user, action: "delete", subject: { kind: "document", id: "1" } }, gate)).toBe(Boolean(appUser))
    expect(await comments.can({ user, action: "read", subject: { kind: "content", id: "docs/a" } }, gate)).toBe(false)
  })

  it("does not turn a site-only reader into a signed-in app user for other actions", async () => {
    installViteHubSiteVisitor(async () => ({ ...ada, roles: ["comments-read"] }))
    const comments = defineComments({ siteAccess: "members", identify: () => null, authorize: ({ user }) => Boolean(user) })
    const { user, gate } = await resolveCommentsIdentity(comments, request())
    const subject = { kind: "page", id: "/" }
    expect(await comments.can({ user, action: "read", subject }, gate)).toBe(true)
    expect(await comments.can({ user, action: "write", subject }, gate)).toBe(false)
    expect(await comments.can({ user, action: "read", subject: { kind: "document", id: "1" } }, gate)).toBe(false)
  })

  it("keeps guest roles and app role names out of member grants", async () => {
    installViteHubSiteVisitor(async () => ({ ...ada, kind: "guest" }))
    const comments = defineComments({ siteAccess: "members", identify: () => ({ id: "app", role: "comments-write" }), authorize: ({ console }) => console === true })
    const { user, gate } = await resolveCommentsIdentity(comments, request())
    expect(await comments.can({ user, action: "write", subject: { kind: "page", id: "/" } }, gate)).toBe(false)
  })

  it("reads the Site access person when the app has no identify and no Auth session", async () => {
    installViteHubSiteVisitor(async () => ada)
    const comments = defineComments({})
    expect((await resolveCommentsIdentity(comments, request())).user).toEqual({ id: "console-ada", name: "Ada", role: "console,comments-write" })
  })

  it("admits Console members on the page within their roles and keeps the app veto", async () => {
    installViteHubSiteVisitor(async () => ada)
    const comments = defineComments({ authorize: ({ console, subject }) => console === true && subject?.id !== "/private" })
    const { user, gate } = await resolveCommentsIdentity(comments, request())
    expect(await comments.can({ user, action: "write" }, gate)).toBe(true)
    expect(await comments.can({ user, action: "read", subject: { kind: "page", id: "/private" } }, gate)).toBe(false)
    expect(await comments.can({ user, action: "read", subject: { kind: "feedback", id: "private" } }, gate)).toBe(false)
    expect(await comments.can({ user, action: "delete" }, gate)).toBe(false)
    expect(await comments.can({ user, action: "read" })).toBe(false)
  })

  it("never treats a guest as a Console member or lets a permissive app widen signed roles", async () => {
    installViteHubSiteVisitor(async () => ({ ...ada, kind: "guest", roles: ["comments-read"] }))
    const comments = defineComments({ authorize: ({ console }) => console === true })
    const { user, gate } = await resolveCommentsIdentity(comments, request())
    expect(await comments.can({ user, action: "read" }, gate)).toBe(false)
    expect(await defineComments({ authorize: () => true }).can({ user, action: "write" }, gate)).toBe(false)
  })

  it("passes the signed Comments handoff through only for a Site access member", async () => {
    const commentsAgent = { project: { id: "app-1", teamId: "team-1", url: "https://docs.example.com/portal" }, resolve: false }
    const comments = defineComments({})
    installViteHubSiteVisitor(async () => ({ ...ada, commentsAgent }))
    expect((await resolveCommentsIdentity(comments, request())).commentsAgent).toEqual(commentsAgent)
    installViteHubSiteVisitor(async () => ({ ...ada, commentsAgent, kind: "guest" }))
    expect((await resolveCommentsIdentity(comments, request())).commentsAgent).toBeUndefined()
  })

  it("prefers the Site access person to the Auth user of the app", async () => {
    installViteHubSiteVisitor(async () => ada)
    const comments = defineComments({})
    const user = await resolveCommentsIdentity(comments, request(), { session: async () => ({ id: "auth-bob", name: "Bob" }) })
    expect(user.user).toEqual({ id: "console-ada", name: "Ada", role: "console,comments-write" })
  })

  it("reads the Auth user when the browser has no Site access cookie", async () => {
    const comments = defineComments({})
    const user = await resolveCommentsIdentity(comments, request(), { session: async () => ({ id: "auth-bob", name: "Bob" }) })
    expect(user.user).toEqual({ id: "auth-bob", name: "Bob" })
  })
})

describe("the page of a Comments request", () => {
  it("gives `page` the page origin in a relative request that the server sends to itself", async () => {
    const urls: string[] = []
    const comments = defineComments({ page: ({ url }) => {
      urls.push(url.href)
      return undefined
    } })
    const nitroApp = { fetch: async (_request: Request) => {
      const inProcess = new Request("http://localhost/_vitehub/comments/session")
      installRequestStandardContext(inProcess)
      const event = inProcess as Request & CommentsRequestEvent
      await resolveCommentsPage(comments, event, event, "/pricing")
      return new Response()
    } }
    clientRequestPlugin(nitroApp)
    await nitroApp.fetch(new Request("https://docs.example.com/guide"))
    expect(urls).toEqual(["https://docs.example.com/pricing"])
  })
})
