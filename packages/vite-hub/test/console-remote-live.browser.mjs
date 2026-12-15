import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { access, cp, mkdir, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { checkLive, liveApp, liveDirectory, liveSessions } from "./console-live-fixture.mjs"
import { freePort } from "./content-preview-fixture.ts"

async function consoleServer(cleanup) {
  const consoleRoot = resolve(import.meta.dirname, "../../console")
  await access(resolve(import.meta.dirname, "../.vitehub/console-account/index.html"))
  const box = await liveDirectory(cleanup, "console-remote-")
  const root = join(box, "console")
  await mkdir(root)
  for (const file of ["vite.config.ts", "server", "src", "package.json", "vitehub.lock.json"])
    await cp(join(consoleRoot, file), join(root, file), { recursive: true })
  await symlink(join(consoleRoot, "node_modules"), join(root, "node_modules"), "dir")
  await symlink(resolve(import.meta.dirname, ".."), join(box, "vite-hub"), "dir")
  const origin = "http://localhost:" + await freePort()
  const host = fork(new URL("./console-remote-host.mjs", import.meta.url), {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      VITEHUB_CONSOLE_ALLOW_PRIVATE: "true",
      VITEHUB_CONSOLE_SECRET: randomBytes(32).toString("hex"),
      VITEHUB_CONSOLE_URL: origin,
      VITEHUB_DATA_DIR: join(root, ".data"),
      VITEHUB_HOST: "node",
      VITEHUB_PUBLIC_URL: origin,
    },
  })
  const finished = once(host, "exit")
  cleanup.defer(async () => {
    if (host.connected) host.disconnect()
    const timer = setTimeout(() => host.kill(), 5000)
    await finished
    clearTimeout(timer)
  })
  const [message] = await Promise.race([once(host, "message"), finished])
  assert.equal(message, "ready")
  const database = new DatabaseSync(join(root, ".data/database/sqlite.db"))
  cleanup.defer(() => database.close())
  return { origin, database }
}

async function signUp(page, name) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  await page.goto("/")
  await page.getByRole("button", { name: "Create account" }).click()
  await page.getByRole("textbox").fill(name)
  const signedIn = page.waitForResponse(response => response.url().endsWith("/api/account") && response.ok())
  await page.getByRole("button", { name: "Create passkey" }).click()
  const account = await (await signedIn).json()
  assert.equal(account.user.name, name)
  assert.equal(account.hasEmail, false)
  return account
}

test("a remote Console shares the draft through the linked app with signed user roles", { timeout: 240_000 }, async t => {
  await using cleanup = new AsyncDisposableStack()
  const { origin, database } = await consoleServer(cleanup)
  const url = "http://127.0.0.1:" + await freePort()
  await using browsers = new AsyncDisposableStack()
  const sessions = await liveSessions(browsers, origin, url)
  const owner = await signUp(sessions.publisher, "publisher")
  const request = sessions.publisher.request
  const created = await request.post("/api/projects", { data: { url, label: "Trail guide" }, headers: { origin } })
  assert.equal(created.status(), 201)
  const { project } = await created.json()
  const roles = { [owner.user.id]: "publisher" }
  for (const role of ["editor", "viewer"]) {
    const { user } = await signUp(sessions[role], role)
    roles[user.id] = role
    database.prepare("INSERT INTO member (id, user_id, organization_id, role, created_at) VALUES (?, ?, ?, 'member', ?)").run(randomUUID(), user.id, owner.teamId, Date.now())
    database.prepare("UPDATE session SET active_organization_id = ? WHERE user_id = ?").run(owner.teamId, user.id)
  }
  await signUp(sessions.denied, "visitor")
  const remote = { origin, project, roles }
  const app = await liveApp(cleanup, remote)
  const checked = await request.post("/api/projects/" + project.id + "/check", { headers: { origin } })
  assert.equal((await checked.json()).linked, true)
  await checkLive(t, sessions, app, remote)
})
