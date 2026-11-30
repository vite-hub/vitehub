import { execFile, spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { afterAll, expect } from "vitest"

import type { Flow, TemplateApp } from "../flows.ts"
import { jobsClaimCode, selectedMode, selectedTemplates, templateEnv } from "../templates.ts"

const sandboxRuns = selectedMode === "dev" || selectedMode === "docker"
const requests: { method: string, url: string, authorization?: string, body?: unknown }[] = []
let commit = ""

if (selectedMode !== "url" && selectedTemplates.some(template => template.name === "jobs")) {
  const root = mkdtempSync(join(tmpdir(), "vitehub-jobs-fixture-"))
  const work = join(root, "work")
  const git = async (args: string[], cwd = root) => (await promisify(execFile)("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_EMAIL: "dev@example.com", GIT_AUTHOR_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_COMMITTER_NAME: "Dev", LC_ALL: "C" },
  })).stdout.trim()
  await git(["init", "--quiet", "--initial-branch", "main", work])
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "fixture", private: true, scripts: { lint: "node lint.js", test: "node test.js" } }, null, 2))
  writeFileSync(join(work, "test.js"), "console.log('1 test passed')\n")
  writeFileSync(join(work, "lint.js"), "console.log('No lint problems')\n")
  await git(["add", "."], work)
  await git(["commit", "--quiet", "--message", "Add fixture"], work)
  await git(["checkout", "-b", "release"], work)
  await git(["commit", "--quiet", "--allow-empty", "--message", "Release fixture"], work)
  commit = await git(["rev-parse", "HEAD"], work)
  await git(["checkout", "main"], work)
  const bare = join(root, "acme/fixture.git")
  await git(["clone", "--quiet", "--bare", work, bare])

  const repository = { id: 1, name: "fixture", full_name: "acme/fixture", owner: { id: 1, login: "acme", type: "Organization" }, private: false, default_branch: "main" }
  const readBody = async (request: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks)
  }
  const gitHttp = (request: IncomingMessage, url: URL, body: Buffer, response: ServerResponse) => {
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_PROJECT_ROOT: root,
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REMOTE_ADDR: request.socket.remoteAddress ?? "",
        REQUEST_METHOD: request.method ?? "GET",
      },
    })
    const output: Buffer[] = []
    backend.stdout.on("data", (chunk: Buffer) => output.push(chunk))
    backend.on("close", () => {
      const all = Buffer.concat(output)
      const split = all.indexOf("\r\n\r\n")
      const headers = all.subarray(0, split).toString("utf8").split("\r\n").map(line => line.split(/:\s*/, 2) as [string, string])
      const status = Number(headers.find(([name]) => name.toLowerCase() === "status")?.[1].slice(0, 3) ?? 200)
      response.writeHead(status, Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== "status"))).end(all.subarray(split + 4))
    })
    backend.stdin.end(body)
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture")
    const raw = await readBody(request)
    const body = raw.length && url.pathname.startsWith("/api/") ? JSON.parse(raw.toString("utf8")) as unknown : undefined
    requests.push({ method: request.method ?? "GET", url: url.pathname, authorization: request.headers.authorization, body })
    if (url.pathname === "/api/v3/repos/acme/fixture") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(repository))
      return
    }
    const status = url.pathname.match(/^\/api\/v3\/repos\/acme\/fixture\/statuses\/(\w+)$/)
    if (status && request.method === "POST") {
      response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: requests.length, ...body as object, created_at: new Date().toISOString() }))
      return
    }
    if (url.pathname.startsWith("/acme/fixture.git/")) {
      gitHttp(request, url, raw, response)
      return
    }
    response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "Not Found" }))
  })
  await new Promise<void>(resolve => server.listen(0, "0.0.0.0", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The fake GitHub server has no port.")
  const lan = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(?:br-|docker|tailscale|veth|virbr)/.test(name))
    .flatMap(([, entries]) => entries ?? [])
    .find(entry => entry.family === "IPv4" && !entry.internal)
  if (!lan) throw new Error("The Jobs flows need a LAN IPv4 address that Sandbox Task containers can reach.")

  templateEnv.jobs = {
    DIGEST_TO: "team@example.com",
    VITEHUB_PUBLIC_URL: `http://127.0.0.1:${process.env.VITEHUB_TEMPLATE_PORT || 29643}`,
    VITEHUB_GITHUB_BASE_URL: `http://${lan.address}:${address.port}/api/v3`,
    VITEHUB_GITHUB_TOKEN: "fake-github-token",
  }
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
    rmSync(root, { force: true, recursive: true })
  })
}

interface Step { name: string, status: string, detail?: string }
interface Run {
  id: string
  batch?: string
  checks: { name: string, exitCode: number }[]
  commit?: string
  forge?: { status: string, detail: string }
  log: { step: string, text: string }[]
  report?: string
  repositoryId: string
  sandbox?: { status: string, code?: string, message?: string }
  status: string
  steps: Step[]
  trigger: string
}
type Notice = { type: "step", runId: string, step: Step } | { type: "log", runId: string, lines: { text: string }[] }

async function signUp(app: TemplateApp, name: string) {
  const response = await app.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "origin": app.origin },
    body: JSON.stringify({ name, email: `${name}-${Date.now()}@example.com`, password: "jobs-flow-password" }),
  })
  expect(response.status, await response.clone().text()).toBe(200)
  return response.headers.getSetCookie().map(cookie => cookie.split(";", 1)[0]).join("; ")
}

let owner: Promise<string> | undefined

function ownerCookie(app: TemplateApp) {
  owner ??= (async () => {
    const cookie = await signUp(app, "owner")
    const claim = await app.fetch("/api/auth/vitehub/admin-claim", { method: "POST", headers: { "content-type": "application/json", "cookie": cookie, "origin": app.origin }, body: JSON.stringify({ code: jobsClaimCode }) })
    expect(claim.status, await claim.text()).toBeLessThan(300)
    return cookie
  })()
  return owner
}

async function api(app: TemplateApp, path: string, init: RequestInit = {}) {
  return app.fetch(path, { ...init, headers: { "content-type": "application/json", "cookie": await ownerCookie(app), "origin": app.origin, ...init.headers } })
}

async function json<T>(response: Response): Promise<T> {
  const text = await response.text()
  expect(response.status, text).toBeLessThan(300)
  return (text ? JSON.parse(text) : undefined) as T
}

async function listen(app: TemplateApp, room: string) {
  const cookie = await ownerCookie(app)
  const notices: Notice[] = []
  const url = `${app.origin.replace(/^http/, "ws")}/_vitehub/realtime/repositories/${encodeURIComponent(room)}?clientId=${Date.now() % 1_000_000}`
  // SAFETY: Node's WebSocket accepts `headers`, which the DOM type does not declare.
  const socket = new WebSocket(url, { headers: { cookie, origin: app.origin } } as unknown as string[])
  socket.binaryType = "arraybuffer"
  socket.addEventListener("message", (event) => {
    const bytes = new Uint8Array(event.data as ArrayBuffer)
    if (bytes[0] !== 6) return
    let length = 0
    let offset = 1
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[offset++]!
      length += (byte & 0x7F) * 2 ** shift
      if (byte < 0x80) break
    }
    const frame = JSON.parse(new TextDecoder().decode(bytes.subarray(offset, offset + length))) as { kind: string, body: Notice }
    if (frame.kind === "notice") notices.push(frame.body)
  })
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", () => reject(new Error(`The Realtime socket ${url} did not open.`)), { once: true })
  })
  return { notices, close: () => socket.close() }
}

let nightly: Promise<{ run: Run, notices: Notice[] }> | undefined

function nightlyRun(app: TemplateApp) {
  nightly ??= (async () => {
    for (const repository of await json<{ id: string }[]>(await api(app, "/api/repositories"))) {
      await json(await api(app, `/api/repositories/${repository.id}`, { method: "DELETE" }))
    }
    const repository = await json<{ id: string }>(await api(app, "/api/repositories", { method: "POST", body: JSON.stringify({ source: "acme/fixture", branch: "release" }) }))
    await json(await api(app, "/api/repositories", { method: "POST", body: JSON.stringify({ source: "acme/inaccessible" }) }))
    const room = await listen(app, repository.id)
    try {
      await json(await api(app, "/api/nightly", { method: "POST" }))
      const deadline = Date.now() + 100_000
      let last: Run | undefined
      while (Date.now() < deadline) {
        const [summary] = await json<Run[]>(await api(app, `/api/runs?repository=${repository.id}`))
        last = summary
        if (summary && (summary.status === "passed" || summary.status === "failed")) {
          const run = await json<Run>(await api(app, `/api/runs/${summary.id}`))
          last = run
          const digests = await json<{ batch: string }[]>(await api(app, "/api/digests"))
          if (step(run, "digest")?.status === "passed" && digests.some(item => item.batch === run.batch)) {
            return { run, notices: room.notices.filter(notice => notice.runId === summary.id) }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      throw new Error(`The nightly run of acme/fixture did not finish in 100 seconds. Last run: ${JSON.stringify(last)}. Notices: ${JSON.stringify(room.notices)}`)
    }
    finally {
      room.close()
    }
  })()
  return nightly
}

const step = (run: Run, name: string) => run.steps.find(item => item.name === name)

export const jobs: Record<string, Flow> = {
  auth: async (app) => {
    const anonymous = await app.fetch("/api/repositories")
    const page = await app.fetch("/", { redirect: "manual" })

    expect(anonymous.status).toBe(401)
    expect(page.status).toBe(302)
    expect(page.headers.get("location")).toMatch(/^\/login/)
    const visitorCookie = await signUp(app, "visitor")
    const visitor = await app.fetch("/api/repositories", { headers: { cookie: visitorCookie } })
    const wrongCode = await app.fetch("/api/auth/vitehub/admin-claim", { method: "POST", headers: { "content-type": "application/json", "cookie": visitorCookie, "origin": app.origin }, body: JSON.stringify({ code: "not-the-code" }) })
    expect(visitor.status).toBe(403)
    expect(wrongCode.status).toBe(403)
    expect(await wrongCode.json()).toMatchObject({ message: "The claim code is wrong." })
    for (const source of ["file:///etc", "https://gitlab.com/acme/fixture", "../acme"]) {
      const response = await api(app, "/api/repositories", { method: "POST", body: JSON.stringify({ source }) })
      expect(response.status, source).toBe(400)
    }
  },
  database: async (app) => {
    const { run } = await nightlyRun(app)
    const watched = await json<{ source: string, branch: string }[]>(await api(app, "/api/repositories"))
    const again = await api(app, "/api/repositories", { method: "POST", body: JSON.stringify({ source: "https://github.com/acme/fixture.git", branch: "release" }) })
    const main = await json<{ id: string, source: string, branch: string }>(await api(app, "/api/repositories", { method: "POST", body: JSON.stringify({ source: "acme/fixture" }) }))

    expect(watched.map(item => [item.source, item.branch])).toEqual([["acme/fixture", "release"], ["acme/inaccessible", ""]])
    expect(again.status).toBe(409)
    expect([main.source, main.branch]).toEqual(["acme/fixture", ""])
    expect(run.log.length).toBeGreaterThan(sandboxRuns ? 3 : 1)
    await json(await api(app, `/api/repositories/${main.id}`, { method: "DELETE" }))
  },
  schedule: async (app) => {
    const { run } = await nightlyRun(app)

    expect(run.trigger).toBe("schedule")
    expect(run.batch).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    const setup = async () => await json<{ keys: { name: string }[], schedule: { cronSecretMissing: boolean } }>(await api(app, "/api/setup"))
    const local = await setup()
    expect(local.keys.map(key => key.name)).toContain("CRON_SECRET")
    expect(local.schedule.cronSecretMissing).toBe(false)
    if (selectedMode === "vercel") {
      process.env.VERCEL = "1"
      try {
        expect((await setup()).schedule.cronSecretMissing).toBe(true)
      }
      finally {
        delete process.env.VERCEL
      }
    }
  },
  queue: async (app) => {
    const { run } = await nightlyRun(app)
    const runs = await json<Run[]>(await api(app, `/api/runs?repository=${run.repositoryId}`))

    expect(runs.map(item => item.id)).toEqual([run.id])
    expect(step(run, "checkout")?.status).toBe("passed")
  },
  workflow: async (app) => {
    const { run } = await nightlyRun(app)

    expect(run.steps.map(item => [item.name, item.status])).toEqual([
      ["checkout", "passed"],
      ["checks", sandboxRuns ? "passed" : "skipped"],
      ["report", "passed"],
      ["digest", "passed"],
    ])
    expect(run.status).toBe(sandboxRuns ? "passed" : "failed")
  },
  sandbox: async (app) => {
    const { run } = await nightlyRun(app)
    const setup = await json<{ sandbox: { ready: boolean } }>(await api(app, "/api/setup"))

    if (sandboxRuns) {
      expect(run.sandbox).toEqual({ status: "ran" })
      expect(run.commit).toBe(commit)
      expect(run.checks.map(check => [check.name, check.exitCode])).toEqual([["test", 0], ["lint", 0]])
      expect(run.log.map(line => line.text)).toContain("1 test passed")
    }
    else {
      expect(run.sandbox?.status, JSON.stringify(run.sandbox)).toBe("not-configured")
      expect(step(run, "checks")?.detail).toBe("Sandbox not configured. See Setup.")
    }
    expect(setup.sandbox.ready).toBe(sandboxRuns)
  },
  forge: async (app) => {
    const { run } = await nightlyRun(app)

    expect(step(run, "checkout")?.detail).toBe("Branch release.")
    expect(requests.some(request => request.url === "/api/v3/repos/acme/fixture" && request.authorization === "Bearer fake-github-token")).toBe(true)
    if (sandboxRuns) {
      const clones = requests.filter(request => request.url.startsWith("/acme/fixture.git/"))
      expect(clones.length).toBeGreaterThan(0)
      expect(clones.every(request => !request.authorization)).toBe(true)
      expect(requests.find(request => request.url === `/api/v3/repos/acme/fixture/statuses/${commit}`)?.body).toMatchObject({ context: "jobs/nightly-review", state: "success" })
      expect(requests.find(request => request.url === `/api/v3/repos/acme/fixture/statuses/${commit}`)?.body).toMatchObject(selectedMode === "dev" ? {} : { target_url: `${templateEnv.jobs?.VITEHUB_PUBLIC_URL}/runs/${run.id}` })
      expect(run.forge?.status).toBe("posted")
    }
    else {
      expect(run.forge?.status).toBe("skipped")
    }
  },
  realtime: async (app) => {
    const { notices } = await nightlyRun(app)
    const steps = notices.flatMap(notice => notice.type === "step" ? [`${notice.step.name}:${notice.step.status}`] : [])

    expect(steps).toEqual(expect.arrayContaining(["checkout:running", "checkout:passed", "report:passed", "digest:passed"]))
    expect(notices.some(notice => notice.type === "log" && notice.lines.some(line => line.text.startsWith("Clone ")))).toBe(true)
  },
  email: async (app) => {
    const { run } = await nightlyRun(app)
    const digests = await json<{ batch: string, delivery: Record<string, string>, subject: string, text: string, to?: string }[]>(await api(app, "/api/digests"))
    const digest = digests.find(item => item.batch === run.batch)

    expect(digest?.to).toBe("team@example.com")
    expect(digest?.subject).toBe(`Nightly review: ${sandboxRuns ? 1 : 2} of 2 repositories need attention`)
    if (selectedMode === "dev") {
      expect(digest?.delivery.driver, JSON.stringify(digest?.delivery)).toBe("outbox")
      expect(digest?.delivery.id).toBeTruthy()
    }
    else {
      expect(digest?.delivery.skipped).toBe("Set RESEND_API_KEY to send the digest.")
    }
    expect(digest?.text).toContain("**acme/fixture** on `release`")
    expect(digest?.text).toContain("**acme/inaccessible**: failed")
  },
  "markdown-template": async (app) => {
    const { run } = await nightlyRun(app)

    expect(run.report).toMatch(/^# acme\/fixture/)
    expect(run.report).not.toContain("{{")
    if (sandboxRuns) {
      expect(run.report).toContain(`Commit ${commit}`)
      expect(run.report).toMatch(/\|\s*test\s*\|/)
    }
    else {
      expect(run.report).toContain("The checks did not run")
    }
  },
}
