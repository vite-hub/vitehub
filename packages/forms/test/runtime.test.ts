import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as postgresProxy } from "drizzle-orm/pg-proxy"
import * as v from "valibot"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { viteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { createDatabaseRateLimit } from "../../database/src/runtime/rate-limit.ts"
import { formsTables } from "../src/database.ts"
import { defineForm } from "../src/index.ts"
import { createFormsHandler, installedForms } from "../src/runtime.ts"
import type { FormsDatabase } from "../src/database.ts"
import type { FormsSharedRateLimit } from "../src/runtime.ts"
import { discoverForms, hubForms, renderFormsHandler, storingForms } from "../src/vite.ts"

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "vitehub-forms-"))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

describe("discoverForms", () => {
  it("finds server/forms/<name> files, sorted, without declarations or tests", () => {
    const root = app({ "server/forms/contact.ts": "", "server/forms/bug-report.mjs": "", "server/forms/types.d.ts": "", "server/forms/contact.test.ts": "", "server/forms/nested/x.ts": "" })
    expect(discoverForms(root).map(form => form.name)).toEqual(["bug-report", "contact"])
    expect(discoverForms(app({}))).toEqual([])
  })

  it("rejects names that are not a route segment and duplicates", () => {
    expect(() => discoverForms(app({ "server/forms/Contact Us.ts": "" }))).toThrow("lowercase letters, digits, and dashes")
    expect(() => discoverForms(app({ "server/forms/contact.ts": "", "server/forms/contact.mjs": "" }))).toThrow("Two files define the form \"contact\"")
  })
})

describe("renderFormsHandler", () => {
  it("imports only the services the app has", () => {
    const forms = [{ name: "contact", file: "/app/server/forms/contact.ts" }]
    const imports = { runtime: "vite-hub/forms/runtime", operations: "vite-hub/forms/operations", database: "vite-hub/forms/database", databases: "@vite-hub/database/runtime/registry", email: "vite-hub/email", auth: "#vitehub/auth/server", standard: "vite-hub/runtime" }
    const bare = renderFormsHandler(forms, { imports })
    expect(bare).not.toContain("useDatabase")
    expect(bare).not.toContain("email")
    expect(bare).toContain("import form0 from \"/app/server/forms/contact.ts\"")
    const full = renderFormsHandler(forms, { imports, database: true, email: true, auth: true })
    expect(full).toContain("import { useDatabase } from \"@vite-hub/database/runtime/registry\"")
    expect(full).toContain("sendEmail: message => email.send(message),")
    expect(full).toContain('import definition from "#vitehub/auth/definition"')
    expect(full).toContain("...definition ? { session } : {},")
    expect(full).toContain("withAnonymousAuthorization(() => true, (_, { user, session }) => user ? { user, session } : null, definition)")
    expect(full).toContain("sendSessionCookies(request, await handler.fetch(request))")
    expect(full).not.toContain("checkRateLimit")
    const shared = renderFormsHandler(forms, { imports: { ...imports, rateLimit: "vite-hub/rate-limit" }, rateLimit: true })
    expect(shared).toContain("import { checkRateLimit } from \"vite-hub/rate-limit\"")
    expect(shared).toContain("  rateLimit: checkRateLimit,")
  })

  it("counts in the Database when the app has one and Rate Limit has no shared store", () => {
    const forms = [{ name: "contact", file: "/app/server/forms/contact.ts" }]
    const imports = { runtime: "vite-hub/forms/runtime", operations: "vite-hub/forms/operations", database: "vite-hub/forms/database", databases: "@vite-hub/database/runtime/registry", databaseRateLimit: "vite-hub/database", rateLimit: "vite-hub/rate-limit" }

    const counted = renderFormsHandler(forms, { imports, database: true })
    expect(counted).toContain("import { useDatabaseRateLimit } from \"vite-hub/database\"")
    expect(counted).toContain("  rateLimit: useDatabaseRateLimit(),")
    expect(renderFormsHandler(forms, { imports })).not.toContain("useDatabaseRateLimit")
    const shared = renderFormsHandler(forms, { imports, database: true, rateLimit: true })
    expect(shared).toContain("  rateLimit: checkRateLimit,")
    expect(shared).not.toContain("useDatabaseRateLimit")
  })
})

const storing = "import { defineForm } from '@vite-hub/forms'\nexport default defineForm({ schema })\n"
const notifying = "import { defineForm } from '@vite-hub/forms'\nexport default defineForm({ schema, store: false, notify: { email: { to: 'a@b.c' } } })\n"

describe("hubForms without a Database", () => {
  const configure = async (root: string, command: "build" | "serve") => {
    const plugin = hubForms()
    const handler = (plugin.config as { handler: (config: object, env: { command: string, mode: string }) => Promise<void> }).handler
    await handler({ root }, { command, mode: command === "build" ? "production" : "development" })
    return root
  }

  it("fails a build when a form stores submissions", async () => {
    const root = app({ "server/forms/contact.ts": storing, "server/forms/notify.ts": notifying })
    expect(storingForms(discoverForms(root)).map(form => form.name)).toEqual(["contact"])
    await expect(configure(root, "build")).rejects.toMatchObject({ code: "FORMS_B0002", message: expect.stringContaining("server/forms/contact.ts") })
  })

  it.each([
    ["store: false, ...{ store: true }", true],
    ["store: false, [key]: true", true],
    ["store: false, [key]: false", true],
    ["...options, store: false", false],
    ["[key]: true, store: false", false],
    ["store: false, ['store']: true", true],
    ["store: false, ['notify']: notify", false],
  ])("classifies overrides in source order: %s", (members, stores) => {
    const root = app({ "server/forms/contact.ts": `export default defineForm({ schema, ${members} })` })
    expect(storingForms(discoverForms(root)).length > 0).toBe(stores)
  })

  it("builds when every form sets store: false", async () => {
    const root = await configure(app({ "server/forms/notify.ts": notifying }), "build")
    expect(readFileSync(join(root, ".vitehub/nitro/forms/handler.mjs"), "utf8")).not.toContain("memory")
  })

  it("keeps submissions in memory on a development server", async () => {
    const root = await configure(app({ "server/forms/contact.ts": storing }), "serve")
    expect(readFileSync(join(root, ".vitehub/nitro/forms/handler.mjs"), "utf8")).toContain("memory: true,")
  })
})

describe("hubForms with a Database", () => {
  const tables = (files: Record<string, string>) => hubForms({ database: true }).vitehub.databases({ projectRoot: app(files) })

  it("adds the submissions table only when a form stores submissions", async () => {
    expect(await tables({ "server/forms/notify.ts": notifying })).toEqual([])
    expect(await tables({ "server/forms/contact.ts": storing, "server/forms/notify.ts": notifying })).toMatchObject([{ name: "forms", dialect: "sqlite", definition: { export: "formsSchema" }, tables: { formSubmissions: "vitehub_form_submissions" } }])
  })

  it("adds the Postgres table to a Postgres default Database", async () => {
    const files = {
      "server/forms/contact.ts": storing,
      "server/databases/default.ts": "import { defineDatabase } from '@vite-hub/database'\nexport default defineDatabase({ dialect: 'postgresql', schema: {} })\n",
    }
    expect(await tables(files)).toMatchObject([{ name: "forms", dialect: "postgresql", definition: { export: "formsPostgresSchema" } }])
  })
})

describe("createFormsHandler", () => {
  const contact = defineForm({ schema: v.object({ message: v.string() }), rateLimit: { limit: 2, window: "1m" } })
  const unstored = defineForm({ schema: contact.options.schema, store: false, onSubmit: () => {} })
  const post = (name: string, address = "1.1.1.1") => {
    const request = new Request(`https://site.test/_vitehub/forms/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Hi" }) })
    return { request, address }
  }

  it("routes by the last path segment, limits each address, and installs the inbox", async () => {
    let address = "1.1.1.1"
    const handler = createFormsHandler({ forms: { contact }, memory: true, context: () => ({ runtime: { clientAddress: address } }) })
    expect((await handler.fetch(post("missing").request)).status).toBe(404)
    expect((await handler.fetch(post("%E0").request)).status).toBe(404)
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    expect((await handler.fetch(post("contact").request)).status).toBe(429)
    address = "2.2.2.2"
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    const installed = installedForms()
    expect(installed?.names).toEqual(["contact"])
    const [, listed] = await installed!.inbox.list()
    expect(listed).toHaveLength(3)
  })

  it("counts in the shared Rate Limit, so two server processes share one budget", async () => {
    const counts = new Map<string, number>()
    const calls: unknown[] = []
    const rateLimit: FormsSharedRateLimit = async (_, name, options) => {
      calls.push([name, options])
      const used = (counts.get(options.key) ?? 0) + 1
      counts.set(options.key, used)
      return [undefined, used <= options.limit ? { allowed: true } : { allowed: false, reason: "limited", retryAfter: 30 }]
    }
    const one = createFormsHandler({ forms: { contact }, memory: true, rateLimit, context: () => ({ runtime: { clientAddress: "1.1.1.1" } }) })
    const two = createFormsHandler({ forms: { contact }, memory: true, rateLimit, context: () => ({ runtime: { clientAddress: "1.1.1.1" } }) })
    expect((await one.fetch(post("contact").request)).status).toBe(201)
    expect((await two.fetch(post("contact").request)).status).toBe(201)
    const limited = await one.fetch(post("contact").request)
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("30")
    expect(calls[0]).toEqual(["forms", { key: "form:contact:1.1.1.1", limit: 2, window: "1m" }])
  })

  it("counts in the Database, so two Worker isolates share one budget", async () => {
    const db = drizzle({ client: createClient({ url: ":memory:" }) })
    const isolate = (rateLimit?: FormsSharedRateLimit) => createFormsHandler({ forms: { contact }, memory: true, ...(rateLimit ? { rateLimit } : {}), context: () => ({ runtime: { clientAddress: "1.1.1.1" } }) })
    const alone = [isolate(), isolate()]
    expect(await Promise.all([0, 1, 0, 1, 0].map(async index => (await alone[index]!.fetch(post("contact").request)).status))).toEqual([201, 201, 201, 201, 429])

    const shared = [isolate(createDatabaseRateLimit(db)), isolate(createDatabaseRateLimit(db))]
    const statuses = []
    for (const index of [0, 1, 0, 1]) statuses.push((await shared[index]!.fetch(post("contact").request)).status)
    expect(statuses).toEqual([201, 201, 429, 429])
  })

  it("counts in memory and logs when the shared Rate Limit does not answer", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    onTestFinished(() => error.mockRestore())
    const rateLimit: FormsSharedRateLimit = async () => [undefined, { allowed: false, reason: "unavailable", cause: new Error("KV down") }]
    const handler = createFormsHandler({ forms: { contact }, memory: true, rateLimit, context: () => ({ runtime: { clientAddress: "3.3.3.3" } }) })
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    expect((await handler.fetch(post("contact").request)).status).toBe(429)
    expect(error).toHaveBeenCalledWith(expect.stringContaining("counts it in the memory of this process"), new Error("KV down"))
  })

  it("registers the submissions of a signed-in user for Auth deleteAccount", async () => {
    const app = {}
    const handler = createFormsHandler({ forms: { contact }, memory: true, session: async () => ({ user: { id: "user-1", email: "ana@example.com" }, session: {} }) })
    handler.registerUserData(app)
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
    const forms = viteHubUserData(app).find(data => data.owner === "forms")
    expect(viteHubUserData({})).toEqual([])
    expect(forms?.tables).toEqual(["vitehub_form_submissions"])
    await forms!.delete("user-1")
    const [, listed] = await installedForms()!.inbox.list()
    expect(listed).toEqual([])
  })

  it("leaves the inbox empty and completes user cleanup when unstored forms have no SQLite table", async () => {
    const client = createClient({ url: ":memory:" })
    onTestFinished(() => client.close())
    const db = drizzle({ client })
    const app = {}
    const handler = createFormsHandler({ forms: { contact: unstored }, useDatabase: () => ({ db }) })
    handler.registerUserData(app)

    expect(await installedForms()!.inbox.list()).toEqual([undefined, []])
    expect(await installedForms()!.inbox.get("missing")).toMatchObject([{ code: "FORMS_R0002" }, undefined])
    expect(await installedForms()!.inbox.setStatus("missing", "done")).toMatchObject([{ code: "FORMS_R0002" }, undefined])
    await expect(viteHubUserData(app)[0]!.delete("user-1")).resolves.toBeUndefined()
    expect((await handler.fetch(post("contact").request)).status).toBe(201)
  })

  it("still reports missing migrations when a form stores submissions", async () => {
    const client = createClient({ url: ":memory:" })
    onTestFinished(() => client.close())
    const db = drizzle({ client })
    const app = {}
    createFormsHandler({ forms: { contact, unstored }, useDatabase: () => ({ db }) }).registerUserData(app)

    expect(await installedForms()!.inbox.list()).toMatchObject([{ code: "FORMS_TABLES_MISSING" }, undefined])
    await expect(viteHubUserData(app)[0]!.delete("user-1")).rejects.toMatchObject({ code: "FORMS_TABLES_MISSING" })
  })

  it("keeps historical SQLite submissions available for review and cleanup after storage is disabled", async () => {
    const client = createClient({ url: ":memory:" })
    onTestFinished(() => client.close())
    await client.executeMultiple(formsTables.join(";\n"))
    const db = drizzle({ client })
    const useDatabase = () => ({ db })
    const storingHandler = createFormsHandler({ forms: { contact }, useDatabase, session: async () => ({ user: { id: "user-1" }, session: {} }) })
    const response = await storingHandler.fetch(post("contact").request)
    expect(response.status).toBe(201)
    const { id } = await response.json() as { id: string }

    const app = {}
    createFormsHandler({ forms: { contact: unstored }, useDatabase }).registerUserData(app)
    const { inbox } = installedForms()!
    expect(await inbox.list()).toMatchObject([undefined, [{ id }]])
    expect(await inbox.get(id)).toMatchObject([undefined, { id }])
    expect(await inbox.setStatus(id, "done")).toMatchObject([undefined, { id, status: "done" }])
    await viteHubUserData(app)[0]!.delete("user-1")
    expect(await inbox.list()).toEqual([undefined, []])
  })

  it("reads historical submissions from a Postgres Database when storage is disabled, and tolerates a missing table", async () => {
    const query = vi.fn(async () => { throw new Error("relation \"vitehub_form_submissions\" does not exist") })
    const db = postgresProxy(query)
    const app = {}
    createFormsHandler({ forms: { contact: unstored }, useDatabase: () => ({ db: db as unknown as FormsDatabase }) }).registerUserData(app)

    expect(await installedForms()!.inbox.list()).toEqual([undefined, []])
    await expect(viteHubUserData(app)[0]!.delete("user-1")).resolves.toBeUndefined()
    expect(query).toHaveBeenCalled()
  })

  it("refuses `authorize: true` in an app without Auth", () => {
    const admin = defineForm({ schema: v.object({ text: v.string() }), authorize: true })
    expect(() => createFormsHandler({ forms: { admin }, memory: true })).toThrow(/has no Auth Definition.*server\/auth\.ts/)
    expect(() => createFormsHandler({ forms: { admin }, memory: true, session: async () => null })).not.toThrow()
  })

  it("reads the session on the host request and authorizes with a separate body", async () => {
    const { request } = post("contact")
    const session = vi.fn(async () => ({ user: { id: "ada" }, session: {} }))
    const authorize = vi.fn(async ({ request: bounded }: { request: Request }) => {
      expect(bounded).not.toBe(request)
      expect(await bounded.json()).toEqual({ message: "Hi" })
      return true
    })
    const form = defineForm({ schema: contact.options.schema, authorize })
    const handler = createFormsHandler({ forms: { contact: form }, memory: true, session })
    expect((await handler.fetch(request)).status).toBe(201)
    expect(session).toHaveBeenCalledExactlyOnceWith(request)
    expect(authorize).toHaveBeenCalledOnce()
  })

  it("answers 503 without a Database or memory, and stores nothing", async () => {
    const handler = createFormsHandler({ forms: { contact } })
    expect((await handler.fetch(post("contact").request)).status).toBe(503)
    const [, listed] = await installedForms()!.inbox.list()
    expect(listed).toEqual([])
  })

  it("throws the email error so the handler logs it", async () => {
    const form = defineForm({ schema: v.object({ message: v.string() }), store: false, notify: { email: { to: "a@b.c" } } })
    const handler = createFormsHandler({ forms: { form }, sendEmail: async () => [new Error("down"), undefined] })
    expect((await handler.fetch(post("form").request)).status).toBe(502)
  })

  it.each([false, true])("trusts the Cloudflare address only on Cloudflare (host: %s)", async (cloudflare) => {
    const handler = createFormsHandler({ forms: { contact }, memory: true, context: () => ({ runtime: cloudflare ? { cloudflare: { env: {} } } : {} }) })
    const send = (address: string) => {
      const { request } = post("contact")
      request.headers.set("cf-connecting-ip", address)
      return handler.fetch(request)
    }
    expect((await send("1.1.1.1")).status).toBe(201)
    expect((await send("1.1.1.1")).status).toBe(201)
    expect((await send("2.2.2.2")).status).toBe(cloudflare ? 201 : 429)
  })
})

it("createFormsHandler rejects a file that does not default-export defineForm()", () => {
  expect(() => createFormsHandler({ forms: { contact: { schema: {} } } })).toThrow("server/forms/contact must default-export defineForm")
})
