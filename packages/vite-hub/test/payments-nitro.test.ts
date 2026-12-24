import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createHmac } from "node:crypto"
import { join } from "node:path"

import { findViteHubNitroDevEnvironment } from "@vite-hub/internal/dev-endpoint"
import { createBuilder, createServer } from "vite"
import { expect, it, vi } from "vitest"

import { vitehub } from "../src/index.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject, runCli } from "./support/content-cms.ts"

const secret = "whsec_fixture"
const lateMs = 6 * 60_000

function signed(event: { type: string, object: Record<string, unknown> }, offsetMs = 0): RequestInit {
  const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "event", type: event.type, data: { object: event.object } })
  const t = Math.floor((Date.now() + offsetMs) / 1000)
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")
  return { body, headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${v1}` }, method: "POST" }
}

function completed(session: string, fields: Record<string, unknown> = {}) {
  return { type: "checkout.session.completed", object: { id: session, object: "checkout.session", payment_status: "paid", amount_total: 1990, currency: "eur", payment_intent: `pi_${session}`, ...fields } }
}

const files = {
  "index.html": "<!doctype html><title>Shop</title>\n",
  "package.json": JSON.stringify({ name: "payments-nitro", private: true, type: "module" }),
  "server/payments.ts": [
    "import { appendFileSync, writeFileSync } from 'node:fs'",
    "import { definePayments, stripe } from 'vite-hub/payments'",
    "",
    "export default definePayments({",
    "  provider: stripe(),",
    "  async onPaid(payment) {",
    "    if (payment.order === 'kill' && payment.attempts === 1) {",
    "      writeFileSync('kill-entered', '')",
    "      await new Promise(() => {})",
    "    }",
    "    if (payment.order === 'race') await new Promise(resolve => setTimeout(resolve, 300))",
    "    appendFileSync('paid.log', JSON.stringify({ order: payment.order, amount: payment.paidAmount, attempt: payment.attempts }) + '\\n')",
    "  },",
    "})",
    "",
  ].join("\n"),
  "server/routes/buy.post.ts": [
    "import { payments } from 'vite-hub/payments'",
    "",
    "export default {",
    "  async fetch(request: Request) {",
    "    const { order } = await request.json() as { order: string }",
    "    const [error, checkout] = await payments.checkout({ order, amount: 1990, currency: 'eur', name: 'Printed book', email: 'buyer@example.com', successUrl: 'http://shop.test/thanks?session={CHECKOUT_SESSION_ID}', cancelUrl: 'http://shop.test/cart' })",
    "    return error ? Response.json({ code: error.code }, { status: 409 }) : Response.json(checkout)",
    "  },",
    "}",
    "",
  ].join("\n"),
  "server/routes/orders/[order].get.ts": [
    "import { payments } from 'vite-hub/payments'",
    "",
    "export default {",
    "  async fetch(request: Request) {",
    "    const [error, payment] = await payments.get(new URL(request.url).pathname.split('/').pop()!)",
    "    return error ? Response.json({ code: error.code }, { status: 404 }) : Response.json(payment)",
    "  },",
    "}",
    "",
  ].join("\n"),
}

it("takes a payment on the local driver, applies signed Stripe events once, and fulfils an order after a kill inside onPaid", async () => {
  const root = await createProject(files)
  process.chdir(root)
  const app = () => vitehub({ host: "node" })
  const generate = await runCli(root, app(), ["database", "generate"])
  expect(generate.stderr).toBe("")
  expect(generate.exitCode).toBe(0)
  const paid = async () => existsSync(join(root, "paid.log"))
    ? (await readFile(join(root, "paid.log"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as { order: string, amount: number, attempt: number })
    : []

  vi.stubEnv("STRIPE_SECRET_KEY", "")
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret)
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: (options?: unknown) => unknown }
  const dev = await createServer({
    appType: "custom", root, configFile: false, logLevel: "silent",
    plugins: [app(), nitro({ devServer: { runner: "self" } }) as never],
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  })
  const sessions: Record<string, string> = {}
  const urls: Record<string, string> = {}
  try {
    const environment = findViteHubNitroDevEnvironment(dev)
    if (!environment) throw new Error("Expected a Nitro dev environment.")
    const fetchDev = (path: string, init?: RequestInit) => environment.dispatchFetch(new Request(`http://localhost:5173${path}`, init))
    const order = async (id: string) => (await fetchDev(`/orders/${id}`)).json() as Promise<{ status: string, paidAmount: number | null, attempts: number }>
    const webhook = (event: ReturnType<typeof completed>) => fetchDev("/_vitehub/payments/webhook", signed(event))

    for (const id of ["book", "repeat", "race", "free", "discount", "late", "kill"]) {
      const response = await fetchDev("/buy", { body: JSON.stringify({ order: id }), headers: { "content-type": "application/json" }, method: "POST" })
      expect(response.status, await response.clone().text()).toBe(200)
      const checkout = await response.json() as { session: string, url: string }
      const local = new URL(checkout.url)
      expect(`${local.origin}${local.pathname}`).toBe(`http://shop.test/_vitehub/payments/local/${checkout.session}`)
      sessions[id] = checkout.session
      urls[id] = `${local.pathname}${local.search}`
    }

    const page = await fetchDev(urls.book)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain("Printed book")
    const pay = await fetchDev(urls.book, { body: new URLSearchParams({ action: "pay" }), method: "POST" })
    expect(pay.status).toBe(303)
    expect(pay.headers.get("location")).toBe(`http://shop.test/thanks?session=${sessions.book}`)
    expect(await order("book")).toMatchObject({ status: "fulfilled", paidAmount: 1990 })

    expect((await webhook(completed(sessions.repeat!))).status).toBe(200)
    expect((await webhook(completed(sessions.repeat!))).status).toBe(200)

    const race = await Promise.all([
      webhook(completed(sessions.race!)),
      webhook({ ...completed(sessions.race!), type: "checkout.session.async_payment_succeeded" }),
    ])
    expect(race.map(response => response.status).sort()).toEqual([200, 409])
    expect((await webhook(completed(sessions.race!))).status).toBe(200)

    expect((await webhook(completed(sessions.free!, { payment_status: "no_payment_required", amount_total: 0 }))).status).toBe(200)
    expect(await order("free")).toMatchObject({ status: "fulfilled", paidAmount: 0 })
    expect((await webhook(completed(sessions.discount!, { amount_total: 990 }))).status).toBe(200)
    expect(await order("discount")).toMatchObject({ status: "fulfilled", paidAmount: 990 })

    expect((await webhook(completed("cs_unknown"))).status).toBe(200)

    expect((await webhook(completed(sessions.late!))).status).toBe(200)
    expect((await webhook({ ...completed(sessions.late!), type: "checkout.session.expired" })).status).toBe(200)
    expect(await order("late")).toMatchObject({ status: "fulfilled" })

    expect((await fetchDev("/_vitehub/payments/webhook", { ...signed(completed(sessions.repeat!)), headers: { "stripe-signature": "t=1,v1=00" } })).status).toBe(400)
    expect((await paid()).map(row => row.order).sort()).toEqual(["book", "discount", "free", "late", "race", "repeat"])
    expect(await paid()).toContainEqual({ order: "discount", amount: 990, attempt: 1 })
  }
  finally {
    await dev.close()
    vi.unstubAllEnvs()
  }

  delete process.env.STRIPE_SECRET_KEY
  delete process.env.STRIPE_WEBHOOK_SECRET
  const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [app(), nitro() as never], root } as never)
  await builder.buildApp()

  const kill = completed(sessions.kill!)
  const first = await startBuiltServer(root, { STRIPE_WEBHOOK_SECRET: secret })
  const hung = first.fetch("/_vitehub/payments/webhook", signed(kill)).catch((error: unknown) => error)
  try {
    await vi.waitFor(() => expect(existsSync(join(root, "kill-entered"))).toBe(true), { timeout: 10_000, interval: 50 })
    expect(first.pid).toBeTypeOf("number")
    process.kill(first.pid!, "SIGKILL")
    expect(await hung).toBeInstanceOf(Error)
  }
  finally {
    await first.close()
  }

  const restarted = await startBuiltServer(root, { STRIPE_WEBHOOK_SECRET: secret })
  try {
    expect((await restarted.fetch("/_vitehub/payments/webhook", signed(kill))).status).toBe(409)
    expect(await (await restarted.fetch("/orders/kill")).json()).toMatchObject({ status: "paid", attempts: 1 })
    expect(await (await restarted.fetch("/buy", { body: JSON.stringify({ order: "built" }), method: "POST" })).json()).toEqual({ code: "PAYMENTS_NOT_CONFIGURED" })
    expect((await restarted.fetch(`/_vitehub/payments/local/${sessions.kill}`)).status).toBe(404)
  }
  finally {
    await restarted.close()
  }

  const clock = `data:text/javascript,${encodeURIComponent(`const now = Date.now; Date.now = () => now() + ${lateMs}`)}`
  const later = await startBuiltServer(root, { NODE_OPTIONS: `--import=${clock}`, STRIPE_WEBHOOK_SECRET: secret })
  try {
    expect((await later.fetch("/_vitehub/payments/webhook", signed(kill, lateMs))).status).toBe(200)
    expect(await (await later.fetch("/orders/kill")).json()).toMatchObject({ status: "fulfilled", attempts: 2 })
  }
  finally {
    await later.close()
  }
  expect((await paid()).filter(row => row.order === "kill")).toEqual([{ order: "kill", amount: 1990, attempt: 2 }])
}, 300_000)
