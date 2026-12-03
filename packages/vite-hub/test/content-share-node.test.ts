import { spawn } from "node:child_process"
import { once } from "node:events"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { defineContent, contentShareUrl } from "@vite-hub/content"
import { documents } from "@vite-hub/content/collections"
import { defineContentPreviewPlugin } from "@vite-hub/content/preview"
import { H3, type H3Event } from "h3"
import { build, createNitro, prepare } from "nitro/builder"
import { expect, it, vi } from "vitest"

import { installRequestPolicy } from "../src/_internal/runtime/request-policy.ts"
import { createProject } from "./support/content-cms.ts"

it("keeps a share token only on redirects to the effective request origin", async () => {
  vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
  vi.stubEnv("VITEHUB_TRUST_PROXY", "0")
  const content = defineContent({ workspace: "share-test", collections: { posts: documents({ path: "posts/*.md", fields: {} }) }, logger: false })
  try {
    const { token } = await content.preview.share({ collection: "posts", id: "hello" })
    for (const trustProxy of [true, false]) {
      const requestHooks: Array<(event: H3Event) => void> = []
      const h3 = new H3({ onRequest: (event) => { for (const hook of requestHooks) hook(event) } })
      h3.get("/**", event => new Response(null, {
        status: 302, headers: { location: `${event.url.pathname === "/backend" ? "http" : "https"}://site.test/page` },
      }))
      const app = {
        h3,
        fetch: (request: Request) => h3.fetch(request),
        hooks: { hook: (name: string, handler: (event: H3Event) => void) => { if (name === "request") requestHooks.push(handler) } },
      }
      const fetch = app.fetch
      defineContentPreviewPlugin(content)(app)
      installRequestPolicy(app, { trustProxy })
      const redirect = (path: string) => fetch(new Request(contentShareUrl(`http://site.test${path}`, token), { headers: { "x-forwarded-proto": "https" } }))
      const publicUrl = "https://site.test/page"
      expect((await redirect("/public")).headers.get("location")).toBe(trustProxy ? contentShareUrl(publicUrl, token) : publicUrl)
      const backendUrl = "http://site.test/page"
      expect((await redirect("/backend")).headers.get("location")).toBe(trustProxy ? backendUrl : contentShareUrl(backendUrl, token))
    }
  }
  finally {
    await content.dispose()
    vi.unstubAllEnvs()
  }
})

it("serves share links from the built Node entry after an earlier async plugin", async () => {
  const policy = new URL("../src/_internal/runtime/request-policy.ts", import.meta.url).pathname
  const root = await createProject({
    "package.json": '{"type":"module"}',
    "content.ts": `
      import { defineContent } from "@vite-hub/content"
      import { documents } from "@vite-hub/content/collections"
      export default defineContent({ workspace: "share-test", collections: { posts: documents({ path: "posts/*.md", fields: {} }) }, logger: false })
    `,
    "async.ts": `export default async () => {}`,
    "preview.ts": `
      import { defineContentPreviewPlugin } from "@vite-hub/content/preview"
      export default defineContentPreviewPlugin(() => import("./content").then(module => module.default))
    `,
    "policy.ts": `
      import { installRequestPolicy } from ${JSON.stringify(policy)}
      export default app => installRequestPolicy(app, {})
    `,
    "server/routes/link.ts": `
      import content from "../../content"
      export default () => content.preview.share({ collection: "posts", id: "hello" })
    `,
    "server/routes/page.ts": `
      import content from "../../content"
      export default event => ({ shared: content.preview.frame()?.shared ?? false, path: event.url.pathname + event.url.search })
    `,
    "server/routes/redirect.ts": `
      export default event => new Response(null, {
        status: 302,
        headers: { location: (event.url.searchParams.has("away") ? "https://elsewhere.test" : "https://" + event.url.host) + "/page" },
      })
    `,
  })
  const nitro = await createNitro({
    rootDir: root, serverDir: join(root, "server"), preset: "node-server", builder: "rolldown", logLevel: 0,
    plugins: ["async.ts", "preview.ts", "policy.ts"].map(name => join(root, name)),
  })
  try {
    await prepare(nitro)
    await build(nitro)
  }
  finally {
    await nitro.close()
  }

  async function checkServer(trustProxy: boolean): Promise<void> {
    const child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: root,
      env: {
        ...process.env,
        TEST: "",
        NITRO_HOST: "127.0.0.1", NITRO_PORT: "0", VITEHUB_TRUST_PROXY: trustProxy ? "1" : "0",
        VITEHUB_CONTENT_KEY: Buffer.alloc(32, 7).toString("base64"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stderr = ""
    child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text })
    const output = createInterface({ input: child.stdout })
    const closed = once(child, "close").catch(() => undefined)
    const signal = AbortSignal.timeout(10_000)
    try {
      const base = await new Promise<URL>((resolve, reject) => {
        child.once("error", reject)
        child.once("close", (code, exitSignal) => reject(new Error(`Nitro stopped before listening (${code ?? exitSignal}): ${stderr}`)))
        signal.addEventListener("abort", () => reject(new Error(`Nitro did not report its listening address: ${stderr}`)), { once: true })
        output.on("line", (line) => {
          const url = /Listening on: (http:\/\/\S+)/.exec(line)?.[1]
          if (url) resolve(new URL(url))
        })
      })
      const { token } = await (await fetch(new URL("/link", base), { signal })).json() as { token: string }
      expect(token).toMatch(/^s1\./)
      const query = `vitehub-content-draft=${token}`
      const page = await fetch(new URL(`/page?${query}`, base), { signal })
      expect(page.headers.get("cache-control")).toBe("private, no-store")
      expect(await page.json()).toEqual({ shared: true, path: "/page" })
      const forward = { redirect: "manual", headers: { "x-forwarded-proto": "https" }, signal } as const
      const redirect = await fetch(new URL(`/redirect?${query}`, base), forward)
      expect(redirect.headers.get("location")).toBe(`https://${base.host}/page${trustProxy ? `?${query}` : ""}`)
      const away = await fetch(new URL(`/redirect?${query}&away=1`, base), forward)
      expect(away.headers.get("location")).toBe("https://elsewhere.test/page")
    }
    finally {
      output.close()
      child.kill("SIGKILL")
      await closed
    }
  }
  await checkServer(true)
  await checkServer(false)
}, 60_000)
