import { describe, expect, it } from "vitest"

import { buildHints, providerEnabled, readOutputFile } from "./helpers.ts"
import { getCloudflareQueueName } from "../../packages/queue/src/internal/cloudflare-resource-name.ts"
import { rateLimitDurableObjectBinding, rateLimitDurableObjectClassName, rateLimitDurableObjectMigrationTag } from "../../packages/rate-limit/src/internal/durable-object-counter.ts"

const BUNDLE = "playground/vite/dist/vite/index.js"
const WRANGLER = "playground/vite/dist/vite/wrangler.json"

const bundle = () => readOutputFile(BUNDLE, buildHints.cloudflare)
const wrangler = () => JSON.parse(readOutputFile(WRANGLER, buildHints.cloudflare))

const importsOf = (source: string, specifier: string) =>
  new RegExp(`(from\\s+|require\\(|import\\()\\s*["']${specifier.replaceAll("/", "\\/")}["']`).test(source)

describe.runIf(providerEnabled("cloudflare"))("cloudflare provider output", () => {
  it("bundle excludes Vercel runtime dependencies", () => {
    expect(importsOf(bundle(), "@vercel/functions"), "@vercel/functions leaked into the Cloudflare bundle").toBe(false)
    expect(importsOf(bundle(), "@vercel/blob"), "@vercel/blob leaked into the Cloudflare bundle").toBe(false)
  })

  it("bundle excludes bare @cloudflare/sandbox imports", () => {
    expect(importsOf(bundle(), "@cloudflare/sandbox")).toBe(false)
  })

  it("bundle excludes Vite runtime code", () => {
    expect(/import\(["']vite["']\)/.test(bundle())).toBe(false)
  })

  it("bundle does not call createRequire(import.meta.url)", () => {
    expect(/createRequire\(\s*import\.meta\.url\s*\)/.test(bundle())).toBe(false)
  })

  it("wrangler.json declares the daily-marker cron trigger", () => {
    expect(wrangler().triggers?.crons).toContain("* * * * *")
  })

  it("allows queue consumers to report live markers through the public Worker URL", () => {
    expect(wrangler().compatibility_flags).toContain("global_fetch_strictly_public")
  })

  it("gives the welcome-email queue one consumer, so its concurrency holds for the deployment", () => {
    expect(wrangler().queues.consumers).toEqual(expect.arrayContaining([expect.objectContaining({ max_concurrency: 1, queue: getCloudflareQueueName("welcome-email", process.env.VITEHUB_QUEUE_NAME_PREFIX?.trim()) })]))
  })

  it("wrangler.json declares kv namespaces", () => {
    expect(Array.isArray(wrangler().kv_namespaces)).toBe(true)
    expect(wrangler().kv_namespaces.length).toBeGreaterThan(0)
  })

  it("wrangler.json declares the Rate Limit Durable Object", () => {
    const config = wrangler()
    expect(config.durable_objects.bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: rateLimitDurableObjectBinding, class_name: rateLimitDurableObjectClassName }),
    ]))
    expect(config.migrations).toEqual(expect.arrayContaining([
      expect.objectContaining({ tag: rateLimitDurableObjectMigrationTag, new_sqlite_classes: [rateLimitDurableObjectClassName] }),
    ]))
    expect(config.ratelimits).toBeUndefined()
  })

  it("wrangler.json declares D1 databases", () => {
    expect(wrangler().d1_databases).toEqual(expect.arrayContaining([
      expect.objectContaining({ binding: "DB" }),
      expect.objectContaining({ binding: "DB_ANALYTICS" }),
    ]))
  })

  it("wrangler.json has no Workspace Artifacts bindings", () => {
    expect(wrangler().artifacts).toBeUndefined()
  })
})
