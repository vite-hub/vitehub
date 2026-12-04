import type { Browser, BrowserContext, Cookie, Page, Request } from "playwright-core"

import type { BuiltServer } from "./content-preview-fixture.ts"

interface PageElement {
  name: string
  method: string
  action: string
  target: string
  type: string
  value: string
  textContent: string | null
  append(...nodes: PageElement[]): void
  getAttribute(name: string): string | null
  remove(): void
  submit(): void
}
declare const document: {
  body: PageElement
  createElement(tag: string): PageElement
  getElementById(id: string): PageElement | null
  querySelector(selector: string): PageElement | null
}
declare const location: { pathname: string, search: string, hash: string }

export const browserChecks = process.env.CONTENT_PREVIEW_BROWSER === "1"

interface FrameResult {
  error?: string
  title?: string
  body?: string
  other?: string
  cookie?: string
  method?: string
  type?: string
  frame?: string
  address: string
}

interface Sent {
  url: string
  method: string
  form: boolean
  seenCookie?: string
  hopTitle?: string
  status?: number
}

function jar(cookies: Cookie[]): string[] {
  return cookies.map(cookie => `${cookie.name}=${cookie.value}; Path=${cookie.path}; HttpOnly=${cookie.httpOnly}; Secure=${cookie.secure}; Session=${cookie.expires === -1}`).sort()
}

async function frame(page: Page, origin: string, path: string, token: string): Promise<FrameResult> {
  const value = JSON.stringify({ token, document: { collection: "posts", id: "hello", data: { title: "On screen" }, body: "# On screen\n\nUnsaved body." } })
  const action = new URL(path, origin)
  action.searchParams.set("vitehub-content-preview", "")
  const name = `frame-${Math.random().toString(36).slice(2)}`
  await page.evaluate(({ action, name, value }) => {
    const iframe = document.createElement("iframe")
    iframe.name = name
    document.body.append(iframe)
    const form = document.createElement("form")
    form.method = "post"
    form.action = action
    form.target = name
    const input = document.createElement("input")
    input.type = "hidden"
    input.name = "vitehub-content-preview"
    input.value = value
    form.append(input)
    document.body.append(form)
    form.submit()
    form.remove()
  }, { action: action.href, name, value })
  const child = await (async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const found = page.frame({ name })
      if (found && found.url() !== "about:blank" && found.url() !== "") return found
      await page.waitForTimeout(50)
    }
    throw new Error(`The frame for ${path} did not navigate.`)
  })()
  await child.waitForLoadState("load")
  return await child.evaluate(() => {
    const text = (id: string) => document.getElementById(id)?.textContent ?? undefined
    const error = document.querySelector("meta[name=\"vitehub-content-preview-error\"]")?.getAttribute("content") ?? undefined
    return {
      ...(error === undefined ? {} : { error }),
      ...(document.querySelector("h1") ? { title: document.querySelector("h1")!.textContent ?? "" } : {}),
      body: text("body"),
      other: text("other"),
      cookie: text("cookie"),
      method: text("method"),
      type: text("type"),
      frame: text("frame"),
      address: `${location.pathname}${location.search}${location.hash}`,
    }
  })
}

function record(context: BrowserContext): Sent[] {
  const sent: Sent[] = []
  const entries = new Map<Request, Sent>()
  context.on("request", (request) => {
    if (!request.isNavigationRequest()) return
    const entry = { url: request.url(), method: request.method(), form: (request.postData() ?? "").includes("vitehub-content-preview=") }
    entries.set(request, entry)
    sent.push(entry)
  })
  context.on("response", (response) => {
    const entry = entries.get(response.request())
    if (!entry) return
    entry.status = response.status()
    const headers = response.headers()
    if (headers["x-seen-cookie"] !== undefined) entry.seenCookie = headers["x-seen-cookie"]
    if (headers["x-frame-title"] !== undefined) entry.hopTitle = headers["x-frame-title"]
  })
  return sent
}

async function seed(context: BrowserContext, origin: string): Promise<void> {
  const page = await context.newPage()
  for (const path of ["/admin/set", "/set-root", "/deep/set"]) await page.goto(`${origin}${path}`)
  await page.close()
}

async function ordinary(browser: Browser, origin: string, path: string): Promise<{ cookie?: string, title?: string, jar: string[] }> {
  const context = await browser.newContext()
  try {
    await seed(context, origin)
    const page = await context.newPage()
    await page.goto(`${origin}${path}`)
    const read = await page.evaluate(() => ({ cookie: document.getElementById("cookie")?.textContent ?? undefined, title: document.querySelector("h1")?.textContent ?? undefined }))
    return { ...read, jar: jar(await context.cookies()) }
  }
  finally {
    await context.close()
  }
}

export async function expectBrowserFrameRedirects(server: BuiltServer, token: string, expect: typeof import("vitest").expect, extraPaths: string[] = []): Promise<number> {
  const { chromium } = await import("playwright-core")
  const origin = `http://127.0.0.1:${server.port}`
  const browser = await chromium.launch({ headless: true })
  let checks = 0
  const check = (callback: () => void) => {
    callback()
    checks++
  }
  try {
    const run = async (path: string) => {
      const context = await browser.newContext()
      try {
        await seed(context, origin)
        const sent = record(context)
        const all: string[] = []
        context.on("request", request => void all.push(`${request.method()} ${request.url()}`))
        const page = await context.newPage()
        await page.goto(`${origin}/echo`)
        sent.length = 0
        const result = await frame(page, origin, path, token)
        await page.waitForTimeout(500)
        return { result, sent, all, jar: jar(await context.cookies()) }
      }
      finally {
        await context.close()
      }
    }
    const privateValues = [token, "On screen", "On%20screen", "On+screen", "Unsaved"]
    const expectChain = (sent: Sent[], hops = true) => {
      for (const entry of sent) {
        expect(entry).toMatchObject({ method: "POST", form: true })
        for (const value of privateValues) expect(entry.url).not.toContain(value)
        if (hops && entry.status === 307) expect(entry.hopTitle).toBe("On screen")
      }
    }

    const admin = await run("/admin/frame")
    check(() => expect(admin.sent.map(entry => [new URL(entry.url).pathname, entry.status])).toEqual([["/admin/frame", 307], ["/echo", 200]]))
    check(() => expect(admin.sent[0]!.seenCookie).toContain("admin=secret"))
    check(() => expect(admin.result.cookie).not.toContain("admin="))
    check(() => expect(admin.result.cookie).toBe("pref=root; gone=1"))
    check(() => expect(admin.result).toMatchObject({ title: "On screen", body: "# On screen\n\nUnsaved body.", other: "Other published", frame: "hello", method: "GET", type: "", address: "/echo?vitehub-content-preview=1" }))
    check(() => expectChain(admin.sent))
    const adminEcho = await run("/admin/echo")
    check(() => expect(adminEcho.result.cookie).toContain("admin=secret"))

    const signIn = await run("/sign-in")
    check(() => expect(signIn.sent.map(entry => `${entry.status} ${new URL(entry.url).pathname}${new URL(entry.url).search}`)).toEqual([
      "307 /sign-in?vitehub-content-preview=",
      "307 /locale?vitehub-content-preview=1",
      "307 /en/canonical?x=a%20b&flag&vitehub-content-preview=2",
      "200 /echo?lang=en&vitehub-content-preview=3",
    ]))
    check(() => expect(signIn.sent[1]!.seenCookie).toContain("session=s1"))
    check(() => expect(signIn.result.cookie).toBe("pref=root; gone=1; session=s1"))
    check(() => expect(signIn.result).toMatchObject({ title: "On screen", other: "Other published", address: "/echo?lang=en&vitehub-content-preview=3#intro" }))
    check(() => expect(signIn.jar).toContain("scoped=1; Path=/admin; HttpOnly=false; Secure=false; Session=true"))
    check(() => expectChain(signIn.sent))
    const signInOrdinary = await ordinary(browser, origin, "/sign-in")
    check(() => expect(signIn.jar).toEqual(signInOrdinary.jar))
    check(() => expect(signIn.result.cookie).toBe(signInOrdinary.cookie))

    const deep = await run("/deep/start")
    check(() => expect(deep.result.cookie).toBe("pref=deep; pref=root; gone=1"))
    const out = await run("/deep/out")
    check(() => expect(out.sent[0]!.seenCookie).toBe("pref=deep; pref=root; gone=1"))
    check(() => expect(out.result.cookie).toBe("pref=root; gone=1"))
    const deepOrdinary = await ordinary(browser, origin, "/deep/start")
    const outOrdinary = await ordinary(browser, origin, "/deep/out")
    check(() => expect([deep.result.cookie, out.result.cookie]).toEqual([deepOrdinary.cookie, outOrdinary.cookie]))
    check(() => expect([deep.jar, out.jar]).toEqual([deepOrdinary.jar, outOrdinary.jar]))
    const prefixes = await run("/prefixes")
    const prefixesOrdinary = await ordinary(browser, origin, "/prefixes")
    check(() => expect(prefixes.jar).toEqual(prefixesOrdinary.jar))
    check(() => expect(prefixes.result.cookie).toBe(prefixesOrdinary.cookie))
    check(() => expect(prefixes.jar.some(cookie => cookie.startsWith("gone="))).toBe(false))
    check(() => expect(prefixes.jar.some(cookie => cookie.startsWith("__Host-bad=") || cookie.startsWith("__Secure-bad="))).toBe(false))
    check(() => expect(prefixes.result.title).toBe("On screen"))

    for (const path of ["/away-local", "/invalid", "/loop", "/away"]) {
      const refused = await run(path)
      check(() => expect(refused.result.error).toBeTruthy())
      check(() => expect(refused.sent.every(entry => new URL(entry.url).origin === origin)).toBe(true))
      check(() => expectChain(refused.sent, path === "/away-local" || path === "/invalid"))
      if (path === "/loop") check(() => expect(refused.sent).toHaveLength(6))
    }

    for (const path of ["/go", "/go-web", ...extraPaths]) {
      const landed = await run(path)
      check(() => expect(landed.result, JSON.stringify({ path, all: landed.all, result: landed.result })).toMatchObject({ title: "On screen" }))
      check(() => expectChain(landed.sent, false))
    }

    const context = await browser.newContext()
    try {
      await seed(context, origin)
      const page = await context.newPage()
      await page.goto(`${origin}/sign-in`)
      check(() => expect(page.url()).toBe(`${origin}/echo?lang=en#intro`))
      const read = await page.evaluate(() => ({ title: document.querySelector("h1")?.textContent, other: document.getElementById("other")?.textContent }))
      check(() => expect(read).toEqual({ title: "Published", other: "Other published" }))
    }
    finally {
      await context.close()
    }
  }
  finally {
    await browser.close()
  }
  return checks
}
