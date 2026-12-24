import { delimiter, join } from "node:path"

import { webPushTables } from "@vite-hub/web-push/database"
import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject, path } from "./support/content-cms.ts"

it("serves the browser client of a built app under a base path, and stops when the session expires", async () => {
  const root = await createProject({
    "index.html": "<!doctype html><html><head><title>Fixture</title></head><body><main>ok</main></body></html>\n",
    "package.json": JSON.stringify({ name: "web-push-build", private: true, type: "module" }),
    "server/auth.ts": "import { defineAuth } from 'vite-hub/auth'\nexport default defineAuth({ database: 'memory', emailAndPassword: { enabled: true }, session: { expiresIn: 8 } })\n",
    "server/databases/default/migrations/20261224000000_push/migration.sql": `${webPushTables.join(";\n--> statement-breakpoint\n")};\n`,
    "server/routes/send.ts": "import { webPush } from 'vite-hub/web-push'\nexport default async (event) => { const [error, report] = await webPush.send({ to: { user: event.url.searchParams.get('user') }, title: 'Hello' }, { event }); return Response.json(error?.code ?? report) }\n",
  })
  process.chdir(root)
  process.env.PATH = `${join(import.meta.dirname, "../node_modules/.bin")}${delimiter}${path}`
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({
    base: "/docs/",
    nitro: { baseURL: "/docs/" },
    cacheDir: `${root}.vite-cache`,
    logLevel: "silent",
    plugins: [vitehub({ auth: true, console: false, database: { migrateOnStart: true }, host: "node", webPush: true }), nitro() as never],
    root,
  } as never)
  await builder.buildApp()

  const server = await startBuiltServer(root, { NODE_ENV: "development", VITEHUB_SECRET: "a-secret-of-at-least-32-characters-long" })
  try {
    const worker = await server.fetch("/docs/_vitehub/web-push/worker.js")
    expect(worker.status).toBe(200)
    expect(worker.headers.get("content-type")).toContain("javascript")
    expect(await worker.text()).toContain("showNotification")
    expect((await server.fetch("/docs/_vitehub/web-push/subscription")).status).toBe(401)

    const signUp = await server.fetch("/docs/api/auth/sign-up/email", {
      body: JSON.stringify({ email: "ada@example.com", name: "Ada", password: "correct-horse-battery" }),
      headers: { "content-type": "application/json", "origin": `http://127.0.0.1:${server.port}` },
      method: "POST",
    })
    expect(signUp.status).toBe(200)
    const cookie = signUp.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ")
    const answer = await server.fetch("/docs/_vitehub/web-push/subscription", { headers: { cookie } })
    expect(await answer.json()).toEqual({ publicKey: expect.stringMatching(/^[\w-]{87}$/) })

    const origin = `http://127.0.0.1:${server.port}`
    const saved = await server.fetch("/docs/_vitehub/web-push/subscription", {
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/expired-session",
        keys: { auth: "BTBZMqHH6r4Tts7J_aSIgg", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4" },
      }),
      headers: { "content-type": "application/json", cookie, origin },
      method: "POST",
    })
    expect(saved.status).toBe(204)
    const { user } = await signUp.json() as { user: { id: string } }
    await new Promise(resolve => setTimeout(resolve, 8500))
    expect(await (await server.fetch(`/docs/send?user=${user.id}`)).json()).toEqual({ failed: 0, gone: 0, sent: 0 })
  }
  finally {
    await server.close()
  }
}, 180_000)
