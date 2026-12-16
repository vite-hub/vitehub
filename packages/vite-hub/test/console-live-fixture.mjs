import assert from "node:assert/strict"
import { mkdir, mkdtempDisposable, readFile, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { vitehub } from "vite-hub"
import { commentsTables } from "../../comments/src/tables.ts"
import { operationRpcBody, operationRpcResult } from "../../internal/test-utils/operation-rpc.ts"
import { capture } from "./console-content-fixture.mjs"
import { contentKey, freePort } from "./content-preview-fixture.ts"

const body = 'Intro.\n\n::field-note{tone="plain"}\n## Morning\n\nWalk **slowly**.\n::\n\nEnd.\n'
const sharedLinks = "[Walk][trail] and [Ride][trail].\n\n[trail]: /walk\n"

export async function liveDirectory(cleanup, name) {
  const cache = resolve(import.meta.dirname, "../../../.cache")
  await mkdir(cache, { recursive: true })
  return cleanup.use(await mkdtempDisposable(join(cache, name))).path
}

export async function liveApp(cleanup, remote) {
  const root = await liveDirectory(cleanup, "console-live-")
  const files = {
    "package.json": JSON.stringify({ name: "trail-guide", private: true, type: "module" }),
    "server/databases/default.ts": `
      import { defineDatabase } from "vite-hub/database"
      export default defineDatabase({ connection: { url: "file:${root}/history.db" }, schema: {} })
    `,
    "server/content.ts": `
      import { authorizeConsoleContent, defineContent } from "vite-hub/content"
      import { cmsContentAuthorize } from "vite-hub/cms/access"
      import { documents } from "vite-hub/content/collections"
      import * as v from "valibot"
      export default defineContent({
        authorize: context => context.user?.role ? cmsContentAuthorize(context) : authorizeConsoleContent(context),
        collections: { posts: documents({ path: "posts/*.md", url: "/:id", fields: { title: v.string() } }) },
        logger: false,
      })
    `,
    "server/role.ts": `
      export function person(request) {
        const role = /role=(\\w+)/.exec(request.headers.get("cookie") ?? "")?.[1]
        return role ? { id: role, name: role, role } : null
      }
    `,
    ...(!remote && {
      "server/realtime/content.ts": `
        import { contentRealtime } from "vite-hub/content/realtime"
        import content from "../content"
        import { person } from "../role"
        const identify = ({ request }) => person(request)
        export default contentRealtime(content, { identify, user: identify })
      `,
    }),
    "server/comments.ts": `
      import { defineComments } from "vite-hub/comments"
      import { cmsCommentsAuthorize } from "vite-hub/cms/access"
      import { person } from "./role"
      export const comments = defineComments({
        authorize: cmsCommentsAuthorize,
        identify: ({ event }) => person(event["~standard"].req),
      })
    `,
    "server/console-authorize.ts": `
      import { person } from "./role"
      import { cmsCan } from "vite-hub/cms/access"
      import { defineConsoleAuthorize } from "vite-hub/console/auth"
      const roles = ${JSON.stringify(remote?.roles ?? {})}
      export default defineConsoleAuthorize(context => {
        const user = context.via === "console" ? { role: roles[context.user.id] } : person(context.request)
        const can = action => cmsCan(user, { content: [action] })
        if (!can("read-draft")) return false
        return { sections: [can("publish") ? "content" : can("write") ? "content:edit" : "content:read", "comments"] }
      })
    `,
    "server/routes/seed.post.ts": `
      import content from "../content"
      export default async () => {
        await content.collection("posts").save("hello", { data: { title: "Day trip" }, body: ${JSON.stringify(body)} })
        await content.collection("posts").save("trails", { data: { title: "Trails" }, body: ${JSON.stringify(sharedLinks)} })
        return await content.publish()
      }
    `,
    "server/routes/hello.ts": `
      import { renderContentHtml } from "vite-hub/content"
      import content from "../content"
      export default async () => {
        const post = await content.collection("posts").get("hello")
        const html = '<!doctype html><html><body><main data-content-field="posts:hello#body">' + await renderContentHtml(post) + '</main></body></html>'
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } })
      }
    `,
  }
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), text)
  }
  await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
  const database = new DatabaseSync(join(root, "history.db"))
  for (const file of ["workspace/test/fixtures/history.sql", "content/test/fixtures/sessions.sql"])
    database.exec(await readFile(resolve(import.meta.dirname, "../..", file), "utf8"))
  for (const statement of commentsTables) database.exec(statement)
  database.close()
  const previous = process.env.VITEHUB_CONTENT_KEY
  cleanup.defer(() => {
    if (previous === undefined) delete process.env.VITEHUB_CONTENT_KEY
    else process.env.VITEHUB_CONTENT_KEY = previous
  })
  process.env.VITEHUB_CONTENT_KEY = contentKey
  if (remote) {
    const { keyVariable, publicKey } = remote.project
    process.env[keyVariable] = publicKey
    cleanup.defer(() => { delete process.env[keyVariable] })
  }
  const port = remote ? Number(new URL(remote.project.url).port) : await freePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await createServer({
    root, configFile: false, logLevel: "silent", cacheDir: join(root, ".cache"),
    plugins: [vitehub({
      host: "node", env: false, publicUrl: origin,
      console: { ...(remote ? { url: remote.origin } : { auth: false }), authorize: "server/console-authorize.ts" },
      realtime: { driver: "memory" },
      blob: { stores: { default: { driver: "fs", base: join(root, "blob") } } },
    })],
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  })
  cleanup.defer(() => server.close())
  await server.listen()
  const response = await fetch(`${origin}/seed`, { method: "POST" })
  assert.equal(response.status, 200)
  return origin
}

export async function liveSessions(cleanup, origin, app = origin) {
  const first = await chromium.launch()
  cleanup.defer(() => first.close())
  const second = await chromium.launch()
  cleanup.defer(() => second.close())
  const errors = []
  async function session(browser, role, mobile = false) {
    const context = await browser.newContext({ baseURL: origin, ...(mobile && { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }) })
    const page = await context.newPage()
    page.setDefaultTimeout(40_000)
    if (origin === app) await page.context().addCookies([{ name: "role", value: role, url: origin }])
    await page.context().route("**/*", route => [origin, app].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort())
    page.on("pageerror", error => errors.push(error.message))
    return page
  }
  const viewer = await session(first, "viewer", true)
  const editor = await session(first, "editor")
  const publisher = await session(second, "publisher")
  const denied = await session(second, "user")
  return { viewer, editor, publisher, denied, errors }
}

export async function rpc(page, origin, operation, input, base = "") {
  const response = await page.request.post(base + "/_vitehub/rpc", {
    headers: { "content-type": "application/json", "x-vitehub-console": "1", origin },
    data: operationRpcBody(operation, input),
  })
  return operationRpcResult(await response.json())
}

export async function checkLive(t, sessions, app, remote) {
  const { viewer, editor, publisher, denied, errors } = sessions
  const base = remote ? "/p/" + remote.project.id : ""
  const path = remote
    ? "/open?" + new URLSearchParams({ project: app, path: "/content/posts/hello" })
    : "/_vitehub/console/content/posts/hello"
  const pages = [editor, publisher, viewer]
  const prefix = remote ? "cms-remote" : "cms-live"
  async function document(page, action, input = {}) {
    return rpc(page, remote?.origin ?? app, "documents.action", { section: "content", action, body: { collection: "posts", id: "hello", ...input } }, base)
  }
  async function append(page, name, suffix) {
    await page.locator('.tiptap[contenteditable="true"]').getByText(name, { exact: true }).click()
    await page.keyboard.press("End")
    await page.keyboard.insertText(suffix)
  }
  let socket
  let connections = 0
  let pongs = 0
  await editor.routeWebSocket(`**${base}/_vitehub/realtime/content/posts/hello*`, ws => {
    connections++
    socket = ws
    const server = ws.connectToServer()
    if (remote) server.onMessage(data => {
      if (data === "pong") pongs++
      ws.send(data)
    })
  })

  await Promise.all(pages.map(page => page.goto(path)))
  await Promise.all(pages.map(page => page.getByText("Live", { exact: true }).first().waitFor({ state: "attached" })))
  assert.equal((await document(denied, "get")).status, remote ? 404 : 403)
  const original = (await document(viewer, "get")).value
  assert.equal(original.body, body)
  assert.equal((await document(viewer, "save", { data: { title: "Wrong" }, body, ifDigest: original.digest })).status, 403)
  const review = { expect: [{ id: "hello", digest: original.digest }] }
  assert.equal((await document(editor, "publish", review)).status, 403)

  await viewer.locator('.tiptap[contenteditable="false"]').waitFor()
  assert.equal(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await capture(publisher, prefix + "-before")
  await Promise.all([append(editor, "Morning", " hike"), append(publisher, "End.", " Return.")])
  await Promise.all(pages.map(async page => {
    await page.locator(".tiptap").getByText("Morning hike").waitFor()
    await page.locator(".tiptap").getByText("End. Return.").waitFor()
  }))
  await publisher.locator(".collaboration-carets__label", { hasText: "editor" }).waitFor()
  await capture(publisher, prefix + "-cursors")
  await capture(viewer, prefix + "-mobile")
  await editor.getByRole("textbox", { name: "Title", exact: true }).fill("Day hike")
  await publisher.getByRole("img", { name: "editor is editing this field" }).first().waitFor()
  const publish = publisher.getByRole("button", { name: "Publish", exact: true })
  await publish.waitFor()
  assert.equal(await editor.getByRole("button", { name: "Publish", exact: true }).count(), 0)
  const history = (await document(viewer, "revisions")).value.revisions
  assert.ok(history.some(revision => revision.ref === "draft" && revision.author?.includes("editor") && revision.author.includes("publisher")))

  const before = connections
  if (remote) {
    const rich = editor.locator('.tiptap[contenteditable="true"]')
    await rich.getByText("Morning hike", { exact: true }).click()
    await editor.keyboard.press("End")
    const received = pongs
    await t.waitFor(() => assert.ok(pongs >= received + 3), { interval: 250, timeout: 55_000 })
    assert.equal(connections, before)
    assert.equal(await rich.evaluate(node => node === document.activeElement && node.contains(getSelection()?.anchorNode)), true)
  }
  await socket.close({ code: 1012 })
  await append(publisher, "Intro.", " Start.")
  await editor.locator(".tiptap").getByText("Intro. Start.").waitFor()
  assert.ok(connections > before)
  let edited = body.replace("Intro.", "Intro. Start.").replace("Morning", "Morning hike").replace("End.", "End. Return.")
  await t.waitFor(async () => {
    const draft = (await document(viewer, "get")).value
    assert.equal(draft.body, edited)
    assert.equal(draft.data.title, "Day hike")
  }, { interval: 250, timeout: 20_000 })
  assert.equal((await document(publisher, "publish", review)).code, "WORKSPACE_CONFLICT")
  const site = await denied.context().newPage()
  await site.goto(app + "/hello")
  await site.getByRole("heading", { name: "Morning", exact: true }).waitFor()

  if (remote) {
    const opening = publisher.context().waitForEvent("page")
    await publisher.getByRole("button", { name: "Open the preview in a new tab" }).click()
    const preview = await opening
    await preview.getByText("Morning hike", { exact: true }).first().waitFor()
    assert.equal(new URL(preview.url()).origin, app)
    let heading = "Morning hike"
    for (const suffix of [" at", " dawn"]) {
      const reload = preview.waitForRequest(request => request.isNavigationRequest() && request.method() === "POST")
      await append(editor, heading, suffix)
      edited = edited.replace(heading, heading + suffix)
      heading += suffix
      const query = new URL((await reload).url()).searchParams
      assert.equal(query.get("vitehub"), "content")
      assert.ok(query.has("vitehub-content-preview"))
      await preview.getByRole("heading", { name: heading, exact: true }).waitFor()
      await preview.getByRole("button", { name: "Draft", exact: true, pressed: true }).waitFor()
    }
    await capture(preview, prefix + "-draft")
    await site.reload()
    await site.getByRole("heading", { name: "Morning", exact: true }).waitFor()
    await capture(site, prefix + "-published")
    await preview.close()
  }
  else {
    await publisher.getByRole("button", { name: "Preview the page" }).click()
    const preview = publisher.frameLocator('#vitehub-document-preview iframe:not([aria-hidden])')
    await preview.getByText("Morning hike").first().waitFor()
    await capture(publisher, prefix + "-draft")
    await publisher.getByRole("tab", { name: "Published", exact: true }).click()
    await preview.getByText("End.", { exact: true }).waitFor()
    await capture(publisher, prefix + "-published")
    await publisher.getByRole("button", { name: "Close the preview" }).click()
  }
  await publish.click()
  await publisher.getByText("Changes published", { exact: true }).first().waitFor()
  await publisher.locator(".tiptap").getByText("Morning hike").waitFor()
  await capture(publisher, prefix + "-after-publish")
  await site.reload()
  await site.getByRole("heading", { name: /Morning hike/ }).waitFor()
  await capture(site, prefix + "-site")
  await viewer.reload()
  await viewer.locator(".tiptap").getByText("Morning hike").waitFor()
  const published = (await document(viewer, "get", { ref: "published" })).value
  assert.equal(published.body, edited)
  assert.equal(published.data.title, "Day hike")

  await editor.goto(path.replace("hello", "trails"))
  await editor.getByText("Read-only here.", { exact: false }).waitFor()
  await editor.locator('.tiptap[contenteditable="false"]').waitFor()
  await editor.getByRole("tab", { name: "Source" }).click()
  const source = editor.getByRole("textbox", { name: "Markdown body" })
  assert.equal(await source.inputValue(), sharedLinks)
  const changed = sharedLinks.replace("/walk", "/coast")
  await source.fill(changed)
  await t.waitFor(async () => {
    assert.equal((await document(viewer, "get", { id: "trails" })).value.body, changed)
  }, { interval: 250, timeout: 20_000 })
  assert.equal((await document(viewer, "get", { id: "trails", ref: "published" })).value.body, sharedLinks)
  assert.deepEqual(errors, [])
}
