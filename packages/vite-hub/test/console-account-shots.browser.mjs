import { mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"

import { chromium } from "playwright-core"

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:4391"
const out = resolve(process.argv[2] ?? ".cache/ui-shots/run")
const only = process.argv[3]
const logoHost = "https://logos.example.com"
const now = Date.parse("2026-12-06T10:00:00Z")
const hour = 3_600_000

const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4f46e5"/><path d="M18 44 32 16l14 28H18Z" fill="#fff"/></svg>`

const account = {
  user: { id: "u1", name: "Maxi Gonzalez", email: "maxi@example.com", image: null },
  hasEmail: true,
  teams: [
    { id: "t1", name: "Personal", slug: "personal-u1" },
    { id: "t2", name: "Acme Platform Engineering", slug: "acme", logo: `${logoHost}/acme.svg` },
    { id: "t3", name: "A team with a name that is far too long to fit in any sidebar or menu we draw", slug: "long" },
  ],
  teamId: "t2",
  roles: ["owner"],
  projects: [
    { id: "p1", url: "https://shop.example.com", label: "Shop", publicKey: "k1", keyVariable: "VITEHUB_CONSOLE_KEY_SHOP" },
    { id: "p2", url: "https://docs.example.com", label: null, publicKey: "k2", keyVariable: "VITEHUB_CONSOLE_KEY_DOCS" },
  ],
}

const members = [
  { id: "m1", role: "owner", createdAt: "2026-01-02T00:00:00Z", userId: "u1", name: "Maxi Gonzalez", email: "maxi@example.com", image: null },
  { id: "m2", role: "admin", createdAt: "2026-02-02T00:00:00Z", userId: "u2", name: "Priya Raman", email: "priya.raman@example.com", image: null },
  { id: "m3", role: "member", createdAt: "2026-03-02T00:00:00Z", userId: "u3", name: "Bartholomew Featherstonehaugh-Wolstenholme the Third", email: "bartholomew.featherstonehaugh-wolstenholme.the.third@a-very-long-company-domain.example.com", image: null },
  { id: "m4", role: "member", createdAt: "2026-04-02T00:00:00Z", userId: "u4", name: "Li Wei", email: "u4@passkey.invalid", image: null },
  { id: "m5", role: "member", createdAt: "2026-05-02T00:00:00Z", userId: "u5", name: "Ana", email: "ana@example.com", image: null },
]

const invitations = [
  { id: "i1", status: "pending", expiresAt: new Date(now + 40 * hour).toISOString(), invitee: "new.hire@example.com", role: "member", link: `${origin}/invite/i1` },
  { id: "i2", status: "pending", expiresAt: new Date(now + 5 * hour).toISOString(), invitee: "someone.with.a.really.long.address.that.keeps.going@subdomain.example-company.com", role: "admin", link: `${origin}/invite/i2` },
]

const apiKeys = [
  { id: "k1", name: "GitHub Actions", start: "vhk_Ab3x", team: { id: "t2", name: "Acme Platform Engineering" }, projectIds: ["p1"], accountWide: false, createdAt: now - 30 * 24 * hour, expiresAt: now + 60 * 24 * hour, lastUsedAt: now - 2 * hour },
  { id: "k2", name: "CLI on Maxi's laptop", start: "vhk_Zz9q", team: { id: "t2", name: "Acme Platform Engineering" }, projectIds: null, accountWide: true, createdAt: now - 10 * 24 * hour, expiresAt: now + 80 * 24 * hour, lastUsedAt: null },
  { id: "k3", name: "Nightly deploy of the staging environment for the documentation website", start: "vhk_Qw2e", team: { id: "t2", name: "Acme Platform Engineering" }, projectIds: ["p1", "p2"], accountWide: false, createdAt: now - 100 * 24 * hour, expiresAt: now - 2 * 24 * hour, lastUsedAt: now - 20 * 24 * hour },
]

const teamEntries = account.teams.map(team => ({ id: team.id, name: team.name, logo: team.logo ?? null, roles: ["owner"] }))

const operations = {
  "members.list": () => ({ members }),
  "invitations.list": () => ({ invitations }),
  "teams.list": () => ({ teams: teamEntries }),
  "keys.list": () => ({ apiKeys }),
  "teams.update": () => ({ team: { id: "t2" } }),
}

const html = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="vitehub-console-mode" content="account"><title>Console</title></head><body><div id="app"></div><div data-vitehub-boot="shell" hidden></div><script type="module" src="/_vitehub/main.ts"></script></body></html>`

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) })

async function install(page) {
  await page.route(`${logoHost}/**`, route => route.request().url().includes("broken")
    ? route.fulfill({ status: 404, body: "" })
    : route.fulfill({ status: 200, contentType: "image/svg+xml", body: logoSvg }))
  await page.route(url => url.origin === origin && url.pathname.startsWith("/api/"), async (route) => {
    const url = new URL(route.request().url())
    const name = /^\/api\/operations\/(.+)$/.exec(url.pathname)?.[1]
    if (name) {
      const operation = decodeURIComponent(name)
      return route.fulfill(json({ changed: "no", durationMs: 0, ok: true, operation, output: operations[operation]?.() ?? {} }))
    }
    if (url.pathname === "/api/account") return route.fulfill(json(account))
    if (url.pathname === "/api/sign-in-methods") return route.fulfill(json({ github: true }))
    if (url.pathname === "/api/auth/passkey/list-user-passkeys") return route.fulfill(json([{ id: "pk1", name: "ViteHub Console", createdAt: "2026-10-01T00:00:00Z" }, { id: "pk2", name: "ViteHub Console", createdAt: "2026-11-20T00:00:00Z" }]))
    if (url.pathname === "/api/auth/list-accounts") return route.fulfill(json([{ providerId: "github" }]))
    return route.fulfill(json({ message: "Not in the fixture." }, 404))
  })
  await page.route(url => url.origin === origin && ["/team", "/team-settings", "/settings"].includes(url.pathname), route => route.fulfill({ status: 200, contentType: "text/html", body: html }))
}

const viewports = [{ name: "1280", width: 1280, height: 1100 }, { name: "390", width: 390, height: 1900 }]
const schemes = ["light", "dark"]

const screens = [
  { name: "team-settings-general", path: "/team-settings", ready: "Team ID" },
  { name: "team-settings-danger", path: "/team-settings#danger", ready: "Archive team" },
  {
    name: "team-settings-general-logo-typed",
    path: "/team-settings",
    ready: "Team ID",
    async act(page) {
      const field = page.getByPlaceholder("https://example.com/logo.png")
      await field.fill(`${logoHost}/typed.svg`)
      await page.waitForTimeout(500)
    },
  },
  {
    name: "team-settings-general-logo-broken",
    path: "/team-settings",
    ready: "Team ID",
    async act(page) {
      const field = page.getByPlaceholder("https://example.com/logo.png")
      await field.fill(`${logoHost}/broken.png`)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(800)
    },
  },
  { name: "members", path: "/team", ready: "Pending invites" },
  {
    name: "members-invite-filled",
    path: "/team",
    ready: "Pending invites",
    async act(page) {
      await page.getByPlaceholder("name@example.com").fill("teammate@example.com")
    },
  },
  { name: "account-settings-api-keys", path: "/settings#vitehub-settings-api-keys", ready: "API keys", wait: "vhk_Ab3x" },
]

const browser = await chromium.launch()
await mkdir(out, { recursive: true })
for (const screen of screens) {
  if (only && !screen.name.includes(only)) continue
  for (const viewport of viewports) {
    for (const scheme of schemes) {
      const context = await browser.newContext({ colorScheme: scheme, viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 })
      const page = await context.newPage()
      await page.clock.install({ time: now })
      await install(page)
      await page.goto(`${origin}${screen.path}`)
      await page.getByText(screen.ready, { exact: false }).first().waitFor({ timeout: 20_000 })
      if (screen.wait) await page.getByText(screen.wait, { exact: false }).first().waitFor({ timeout: 10_000 })
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(800)
      await screen.act?.(page).catch(error => console.warn(`${screen.name}: ${error.message.split("\n")[0]}`))
      await page.screenshot({ path: join(out, `${screen.name}-${viewport.name}-${scheme}.png`) })
      await context.close()
    }
  }
}
await browser.close()
