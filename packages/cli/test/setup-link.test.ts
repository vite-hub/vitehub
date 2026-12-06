import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { denoOrganization } from "../src/setup/deploy/deno.ts"
import { readSetupLinks } from "../src/setup/link.ts"
import { createProject, pnpmManifest, runSetup, viteConfig } from "./setup-helpers.ts"

import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { SetupError, SetupLinkFile, SetupLinkResult, SetupLinkStatus, SetupMissing, SetupStatus } from "../src/setup/index.ts"

const TOKEN = "test-token-7f3a9c"

interface Route {
  status?: number
  fixture: string
}

interface RecordedRequest {
  method: string
  url: string
  authorization: string | undefined
  body: unknown
}

async function fixture(name: string): Promise<string> {
  return await readFile(join(import.meta.dirname, "fixtures/host-api", name), "utf8")
}

function hostApi(routes: Record<string, Route>): { fetch: typeof fetch, requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = []
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const headers = new Headers(init?.headers)
    requests.push({ authorization: headers.get("authorization") ?? undefined, body: init?.body ? JSON.parse(String(init.body)) : undefined, method, url: url.href })
    const route = routes[`${method} ${url.origin}${url.pathname}`]
    if (!route) throw new Error(`unexpected request ${method} ${url.href}`)
    return new Response(await fixture(route.fixture), { headers: { "content-type": "application/json" }, status: route.status ?? 200 })
  }
  return { fetch: fakeFetch, requests }
}

const cloudflareAccount = "023e105f4ecef8ad9ca31a8372d0c353"
const cloudflare = {
  accounts: "GET https://api.cloudflare.com/client/v4/accounts",
  create: `POST https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/workers/workers`,
  worker: `GET https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/workers/workers/my-app`,
}

async function cloudflareProject(files: Record<string, string> = {}): Promise<string> {
  return await createProject({ ".gitignore": "node_modules\n", "package.json": JSON.stringify({ name: "@acme/My App", type: "module" }), "vite.config.ts": viteConfig(`{ host: "cloudflare" }`), ...files })
}

async function readLink(root: string): Promise<SetupLinkFile> {
  return JSON.parse(await readFile(join(root, ".vitehub/link.json"), "utf8")) as SetupLinkFile
}

function wranglerLogin(accounts: readonly { id: string, name: string }[]): { run: HostCliRun, calls: string[] } {
  const calls: string[] = []
  const run: HostCliRun = async (command, args) => {
    if (command === process.execPath) expect(args[0]).toMatch(/[/\\]wrangler[/\\]/u)
    else expect(command).toBe("wrangler")
    const cliArgs = command === process.execPath ? args.slice(1) : args
    calls.push(["wrangler", ...cliArgs].join(" "))
    if (cliArgs[0] === "auth") return { exitCode: 0, stdout: JSON.stringify({ token: TOKEN, type: "oauth" }) }
    return { exitCode: 0, stdout: JSON.stringify({ accounts, loggedIn: true }) }
  }
  return { calls, run }
}

describe("vitehub link", () => {
  it("links an existing Cloudflare Worker and writes no secret", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "My App" }`) })
    const api = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })

    const { exitCode, json, loadConfig, stderr, stdout } = await runSetup<SetupLinkResult>(["link", "--json"], root, { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(exitCode).toBe(0)
    expect(stderr).toBe("")
    expect(loadConfig).not.toHaveBeenCalled()
    expect(json).toMatchObject({
      created: false,
      credentials: { source: "env" },
      file: ".vitehub/link.json",
      gitignore: "added",
      default: "cloudflare",
      hosts: ["cloudflare"],
      link: { account: { id: cloudflareAccount }, host: "cloudflare", project: { id: "e8f70fdbc8b1fb0b8ddb1af166186758", name: "my-app" }, verified: true },
      schemaVersion: 1,
    })
    expect(api.requests).toEqual([{ authorization: `Bearer ${TOKEN}`, body: undefined, method: "GET", url: `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/workers/workers/my-app` }])
    const file = await readFile(join(root, ".vitehub/link.json"), "utf8")
    const { host: _host, ...target } = json.link
    expect(JSON.parse(file)).toEqual({ default: "cloudflare", schemaVersion: 2, targets: { cloudflare: target } })
    expect(new Date(json.link.linkedAt).toString()).not.toBe("Invalid Date")
    expect(file).not.toContain(TOKEN)
    expect(stdout).not.toContain(TOKEN)
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe("node_modules\n.vitehub\n.wrangler\n")
  })

  it("uses the wrangler login and its one account when no env var is set", async () => {
    const root = await cloudflareProject()
    const api = hostApi({ [cloudflare.worker.replace("my-app", "acme-my-app")]: { fixture: "cloudflare-worker.json" } })
    const wrangler = wranglerLogin([{ id: cloudflareAccount, name: "Demo Account" }])

    const { exitCode, json, stdout } = await runSetup<SetupLinkResult>(["link", "--json"], root, {}, { fetch: api.fetch, runHostCli: wrangler.run })

    expect(exitCode).toBe(0)
    expect(api.requests.map(request => request.url)).toEqual([`https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/workers/workers/acme-my-app`])
    expect(json).toMatchObject({ credentials: { source: "host-cli" } })
    expect(wrangler.calls).toEqual(["wrangler auth token --json --env-file .env --config wrangler.json", "wrangler whoami --json --env-file .env --config wrangler.json"])
    expect(stdout).not.toContain(TOKEN)
  })

  it("asks for the account when the Cloudflare token has more than one", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({ [cloudflare.accounts]: { fixture: "cloudflare-accounts-two.json" } })

    const { exitCode, json } = await runSetup<{ error: SetupError, missing: SetupMissing[], rerun: string }>(["link", "--json"], root, { CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(exitCode).toBe(2)
    expect(json.error.code).toBe("SETUP_LINK_ACCOUNT_REQUIRED")
    expect(json.missing).toEqual([{ choices: [{ id: cloudflareAccount, name: "Demo Account" }, { id: "9a7806061c88ada191ed06f989cc3dac", name: "Team Account" }], field: "account" }])
    expect(json.rerun).toBe("vitehub link --host cloudflare --project my-app --account <id>")
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)

    const chosen = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })
    const rerun = await runSetup<SetupLinkResult>(["link", "--json", "--account", cloudflareAccount], root, { CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: chosen.fetch })
    expect(rerun.exitCode).toBe(0)
    expect(rerun.json.link.account).toEqual({ id: cloudflareAccount })
  })

  it("names the one account that the token lists", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({ [cloudflare.accounts]: { fixture: "cloudflare-accounts-one.json" }, [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--json"], root, { CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(exitCode).toBe(0)
    expect(json.link.account).toEqual({ id: cloudflareAccount, name: "Demo Account" })
  })

  it("creates a Worker in the env token's account when Wrangler uses another account", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({
      [cloudflare.accounts]: { fixture: "cloudflare-accounts-one.json" },
      [cloudflare.create]: { fixture: "cloudflare-worker-created.json" },
      [cloudflare.worker]: { fixture: "cloudflare-not-found.json", status: 404 },
    })
    const wrangler = wranglerLogin([{ id: "unrelated-account", name: "Wrangler Account" }])

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--create", "--json"], root, { CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch, runHostCli: wrangler.run })

    expect(exitCode).toBe(0)
    expect(json).toMatchObject({ created: true, link: { account: { id: cloudflareAccount, name: "Demo Account" } } })
    expect(api.requests.map(request => `${request.method} ${request.url.split("?")[0]}`)).toEqual([cloudflare.accounts, cloudflare.worker, cloudflare.create])
    expect(api.requests.every(request => request.authorization === `Bearer ${TOKEN}`)).toBe(true)
    expect(wrangler.calls).toEqual([])
  })

  it("exits 3 for a missing project and creates it with --create", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const env = { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }
    const missing = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-not-found.json", status: 404 } })

    const notFound = await runSetup<{ error: SetupError, rerun: string }>(["link", "--json"], root, env, { fetch: missing.fetch })
    expect(notFound.exitCode).toBe(3)
    expect(notFound.json.error).toMatchObject({ code: "SETUP_LINK_PROJECT_NOT_FOUND", fix: expect.stringContaining("vitehub link --host cloudflare --project my-app --create") })
    expect(notFound.json.rerun).toBe("vitehub link --host cloudflare --project my-app --create")
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)

    const api = hostApi({ [cloudflare.create]: { fixture: "cloudflare-worker-created.json" }, [cloudflare.worker]: { fixture: "cloudflare-not-found.json", status: 404 } })
    const created = await runSetup<SetupLinkResult>(["link", "--create", "--json"], root, env, { fetch: api.fetch })
    expect(created.exitCode).toBe(0)
    expect(created.json).toMatchObject({ created: true, link: { project: { id: "5b1a6c2e0d4f4c0aa7f3e9b2c1d0e8f7", name: "my-app" }, verified: true } })
    expect(api.requests.at(-1)).toMatchObject({ body: { name: "my-app" }, method: "POST" })
  })

  it("links and creates a Vercel project in the team", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const env = { VERCEL_TEAM_ID: "team_a1b2c3d4e5f6g7h8i9j0", VERCEL_TOKEN: TOKEN }
    const found = hostApi({ "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-project.json" } })

    const linked = await runSetup<SetupLinkResult>(["link", "--json"], root, env, { fetch: found.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json).toMatchObject({ gitignore: "no-gitignore", link: { account: { id: "team_a1b2c3d4e5f6g7h8i9j0" }, host: "vercel", project: { id: "prj_12HKQaOmR5t5Uy6vdcQsNIiZgHGB", name: "my-app" }, verified: true } })
    expect(found.requests[0]!.url).toBe("https://api.vercel.com/v9/projects/my-app?teamId=team_a1b2c3d4e5f6g7h8i9j0")

    const missing = hostApi({ "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-not-found.json", status: 404 } })
    expect((await runSetup(["link", "--json"], root, env, { fetch: missing.fetch })).exitCode).toBe(3)

    const create = hostApi({
      "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-not-found.json", status: 404 },
      "POST https://api.vercel.com/v11/projects": { fixture: "vercel-project-created.json" },
    })
    const created = await runSetup<SetupLinkResult>(["link", "--create", "--json"], root, env, { fetch: create.fetch })
    expect(created.exitCode).toBe(0)
    expect(created.json).toMatchObject({ created: true, link: { project: { id: "prj_9ZyXwVuTsRqPoNmLkJiHgFeD" } } })
    expect(create.requests[1]).toMatchObject({ body: { name: "my-app" }, url: "https://api.vercel.com/v11/projects?teamId=team_a1b2c3d4e5f6g7h8i9j0" })
  })

  it("links a Netlify site by its exact name", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "netlify", name: "my-app" }`) })
    const api = hostApi({ "GET https://api.netlify.com/api/v1/sites": { fixture: "netlify-sites.json" } })

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--json"], root, { NETLIFY_AUTH_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(exitCode).toBe(0)
    expect(json.link).toMatchObject({ account: { id: "5f8a9b0c1d2e3f4a5b6c7d8e", name: "Demo Team" }, host: "netlify", project: { id: "3b2a1c0d-9e8f-4a7b-b6c5-d4e3f2a1b0c9", name: "my-app" }, verified: true })
    expect(api.requests[0]!.url).toBe("https://api.netlify.com/api/v1/sites?name=my-app&per_page=100&filter=all&page=1")

    const create = hostApi({
      "GET https://api.netlify.com/api/v1/demo-team/sites": { fixture: "netlify-sites.json" },
      "POST https://api.netlify.com/api/v1/demo-team/sites": { fixture: "netlify-site-created.json" },
    })
    const created = await runSetup<SetupLinkResult>(["link", "--project", "my-new-app", "--account", "demo-team", "--create", "--json"], root, { NETLIFY_AUTH_TOKEN: TOKEN }, { fetch: create.fetch })
    expect(created.exitCode).toBe(0)
    expect(create.requests.map(request => request.method)).toEqual(["GET", "POST"])
    expect(create.requests[1]!.body).toEqual({ name: "my-new-app" })
  })

  it.each([undefined, "demo-team"])("finds an exact Netlify match on a later page (account: %s)", async (account) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "netlify", name: "my-app" }`) })
    const requests: URL[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      requests.push(url)
      expect(init?.method ?? "GET").toBe("GET")
      expect(url.pathname).toBe(account ? `/api/v1/${account}/sites` : "/api/v1/sites")
      const sites = url.searchParams.get("page") === "2"
        ? [{ id: "exact-site", name: "my-app" }]
        : Array.from({ length: 100 }, (_, index) => ({ id: `site-${index}`, name: `my-app-${index}` }))
      return Response.json(sites)
    }

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--create", "--json", ...(account ? ["--account", account] : [])], root, { NETLIFY_AUTH_TOKEN: TOKEN }, { fetch: fetchImpl })

    expect(exitCode).toBe(0)
    expect(json).toMatchObject({ created: false, link: { project: { id: "exact-site", name: "my-app" } } })
    expect(requests.map(url => url.searchParams.get("page"))).toEqual(["1", "2"])
  })

  it("exhausts Netlify pages before creating a missing site", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "netlify", name: "my-new-app" }`) })
    const requests: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method ?? "GET"
      requests.push(`${method} ${url.searchParams.get("page") ?? ""}`)
      if (method === "POST") return new Response(await fixture("netlify-site-created.json"))
      return Response.json(url.searchParams.get("page") === "2" ? [] : Array.from({ length: 100 }, (_, index) => ({ id: `site-${index}`, name: `my-new-app-${index}` })))
    }

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--create", "--json"], root, { NETLIFY_AUTH_TOKEN: TOKEN }, { fetch: fetchImpl })

    expect(exitCode).toBe(0)
    expect(json.created).toBe(true)
    expect(requests).toEqual(["GET 1", "GET 2", "POST "])
  })

  it.each([{}, { DENO_DEPLOY_TOKEN: TOKEN }, { DENO_DEPLOY_ORG: "acme" }])("stores an unverified Deno link without calling an API with env %j", async (env) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "deno", name: "my-app" }`) })

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", "--json"], root, env)

    expect(exitCode).toBe(0)
    expect(json).toMatchObject({ credentials: null, link: { host: "deno", project: { name: "my-app" }, verified: false } })
    expect(json.link.account).toBeUndefined()
  })

  it.each([false, true])("verifies and saves the effective Deno organization with --account=%s", async (explicitAccount) => {
    const root = await createProject({
      "node_modules/.bin/deno": "#!/usr/bin/env node\n",
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig(`{ host: "deno", name: "my-app" }`),
    })
    const calls: string[][] = []
    const runHostCli: HostCliRun = async (_command, args) => {
      calls.push(args.slice(args.indexOf("deploy")))
      return { exitCode: 0, stdout: JSON.stringify({ productionUrl: "https://my-app.acme.deno.net" }) }
    }

    const { exitCode, json } = await runSetup<SetupLinkResult>(["link", ...(explicitAccount ? ["--account", "acme"] : []), "--json"], root, { DENO_DEPLOY_ORG: explicitAccount ? "other" : " acme ", DENO_DEPLOY_TOKEN: TOKEN }, { runHostCli })

    expect(exitCode).toBe(0)
    expect(json.link).toMatchObject({ account: { id: "acme" }, host: "deno", project: { name: "my-app" }, verified: true })
    expect(calls).toEqual([["deploy", "apps", "get", "--json", "--non-interactive", "--org", "acme", "--app", "my-app"]])
    const [link] = (await readSetupLinks(root)).targets
    expect(denoOrganization(link, {})).toBe("acme")
    expect(denoOrganization(link, { DENO_DEPLOY_ORG: "other" })).toBe("acme")
  })

  it.each([false, true])("reports a missing Deno app as a conflict with --create=%s", async (create) => {
    const root = await createProject({ "node_modules/.bin/deno": "#!/usr/bin/env node\n", "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "deno", name: "my-app" }`) })
    const runHostCli: HostCliRun = async () => ({ exitCode: 4, stderr: '{"error":{"code":"NOT_FOUND","message":"Application not found"}}', stdout: "" })

    const { exitCode, json } = await runSetup<{ error: SetupError, rerun?: string }>(["link", "--json", ...(create ? ["--create"] : [])], root, { DENO_DEPLOY_ORG: "acme", DENO_DEPLOY_TOKEN: TOKEN }, { runHostCli })

    expect(exitCode).toBe(3)
    expect(json.error).toMatchObject({ code: "SETUP_LINK_PROJECT_NOT_FOUND", fix: expect.stringContaining("Create the app in Deno Deploy first") })
    expect(json.rerun).toBeUndefined()
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
  })

  it("reports the Deno CLI error without revealing its token", async () => {
    const root = await createProject({
      "node_modules/.bin/deno": "#!/usr/bin/env node\n",
      "package.json": pnpmManifest,
      "vite.config.ts": viteConfig(`{ host: "deno", name: "my-app" }`),
    })
    const runHostCli: HostCliRun = async () => ({ exitCode: 3, stderr: JSON.stringify({ error: { code: "AUTH", message: `Authentication failed: ${TOKEN}` } }), stdout: "" })

    const { exitCode, json, stdout, stderr } = await runSetup<{ error: SetupError }>(["link", "--json"], root, { DENO_DEPLOY_ORG: "acme", DENO_DEPLOY_TOKEN: TOKEN }, { runHostCli })

    expect(exitCode).toBe(1)
    expect(json.error.code).toBe("SETUP_DEPLOY_FAILED")
    expect(stdout).toContain("Authentication failed: <redacted>")
    expect(`${stdout}${stderr}`).not.toContain(TOKEN)
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
  })

  it("links a Vercel project by name with a saved vercel login and no VERCEL_TOKEN", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const probes: string[][] = []
    const runHostCli: HostCliRun = async (command, args) => {
      probes.push([command, ...args])
      return { exitCode: 0, stdout: "saved-user\n" }
    }

    const linked = await runSetup<SetupLinkResult>(["link", "--json"], root, { VERCEL_TEAM_ID: "team_1" }, { runHostCli })

    expect(linked.exitCode, linked.stdout + linked.stderr).toBe(0)
    expect(probes.map(probe => probe.at(-1))).toEqual(["whoami"])
    expect(linked.json).toMatchObject({ created: false, credentials: { source: "host-cli" }, link: { account: { id: "team_1" }, host: "vercel", project: { name: "my-app" }, verified: false } })
    expect(linked.json.link.project).not.toHaveProperty("id")
    expect(linked.stderr).toContain("Set VERCEL_TOKEN to check the link.")
    expect((await readLink(root)).targets.vercel).toMatchObject({ project: { name: "my-app" }, verified: false })

    const loggedOut = await runSetup<{ error: SetupError }>(["link", "--json"], root, {})
    expect(loggedOut.exitCode).toBe(2)
    expect(loggedOut.json.error).toMatchObject({ code: "SETUP_LINK_CREDENTIALS_MISSING", fix: expect.stringContaining("VERCEL_TOKEN") })
  })

  it("requires VERCEL_TOKEN for --create even with a saved Vercel login", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const runHostCli: HostCliRun = async () => ({ exitCode: 0, stdout: "saved-user\n" })

    const { exitCode, json } = await runSetup<{ error: SetupError }>(["link", "--create", "--json"], root, {}, { runHostCli })

    expect(exitCode).toBe(2)
    expect(json.error).toMatchObject({ code: "SETUP_LINK_CREDENTIALS_MISSING", fix: expect.stringContaining("VERCEL_TOKEN") })
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
  })

  it("preserves a verified Vercel target when relinking with only a saved login", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const api = hostApi({ "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-project.json" } })
    const linked = await runSetup<SetupLinkResult>(["link", "--json"], root, { VERCEL_TOKEN: TOKEN }, { fetch: api.fetch })
    expect(linked.exitCode).toBe(0)
    expect(linked.json.link.verified).toBe(true)
    const runHostCli: HostCliRun = async () => ({ exitCode: 0, stdout: "saved-user\n" })

    const relinked = await runSetup<SetupLinkResult>(["link", "--json"], root, {}, { runHostCli })

    expect(relinked.exitCode).toBe(0)
    expect(relinked.json).toMatchObject({ created: false, credentials: { source: "host-cli" }, link: linked.json.link })
    expect((await readSetupLinks(root)).targets).toEqual([linked.json.link])
  })

  it("exits 2 with the login fix when credentials are missing", async () => {
    const root = await cloudflareProject()

    const { exitCode, json, stdout } = await runSetup<{ error: SetupError, missing: SetupMissing[] }>(["link", "--json"], root)

    expect(exitCode).toBe(2)
    expect(json.error).toMatchObject({ code: "SETUP_LINK_CREDENTIALS_MISSING", fix: "Install Wrangler in the project and run `npx wrangler login`, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID." })
    expect(json.missing).toEqual([{ field: "CLOUDFLARE_API_TOKEN" }])
    expect(stdout.trim().split("\n")).toHaveLength(1)
  })

  it("exits 3 on the Node host and 2 when the name is an expression", async () => {
    const node = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig("{ kv: true }") })
    const nodeRun = await runSetup<{ error: SetupError }>(["link", "--json"], node)
    expect(nodeRun.exitCode).toBe(3)
    expect(nodeRun.json.error.code).toBe("SETUP_LINK_HOST_UNSUPPORTED")

    const dynamic = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "cloudflare", name: process.env.APP }`) })
    const dynamicRun = await runSetup<{ error: SetupError, rerun: string }>(["link", "--json"], dynamic, { CLOUDFLARE_API_TOKEN: TOKEN })
    expect(dynamicRun.exitCode).toBe(2)
    expect(dynamicRun.json).toMatchObject({ error: { code: "SETUP_LINK_NAME_REQUIRED" }, rerun: "vitehub link --project <name>" })

    const unknown = await runSetup<{ error: SetupError }>(["link", "--json", "--owner", "x"], node)
    expect(unknown.exitCode).toBe(1)
    expect(unknown.json.error.code).toBe("CLI_R0003")
  })

  it("never prints the token, also when the host API fails", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-not-found.json", status: 403 } })

    const json = await runSetup(["link", "--json"], root, { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })
    const human = await runSetup(["link"], root, { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(json.exitCode).toBe(1)
    expect(human.exitCode).toBe(1)
    expect(json.stdout).toContain("403")
    for (const output of [json.stdout, json.stderr, human.stdout, human.stderr]) expect(output).not.toContain(TOKEN)
  })

  it("keeps a .gitignore that already ignores .vitehub and .wrangler", async () => {
    const root = await cloudflareProject({ ".gitignore": "dist\n/.vitehub/\n**/.wrangler\n", "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })

    const { json } = await runSetup<SetupLinkResult>(["link", "--json"], root, { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })

    expect(json.gitignore).toBe("present")
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe("dist\n/.vitehub/\n**/.wrangler\n")
  })
})

describe("vitehub link with several hosts", () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN, VERCEL_TEAM_ID: "team_a1b2c3d4e5f6g7h8i9j0", VERCEL_TOKEN: TOKEN }
  const api = () => hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" }, "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-project.json" } })

  it("links Cloudflare, then Vercel, and keeps both with Cloudflare as the default", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const cloudflareLink = await runSetup<SetupLinkResult>(["link", "--json"], root, env, { fetch: api().fetch })
    expect(cloudflareLink.exitCode).toBe(0)
    expect(cloudflareLink.stderr).toBe("")

    const vercelLink = await runSetup<SetupLinkResult>(["link", "--host", "vercel", "--json"], root, env, { fetch: api().fetch })
    expect(vercelLink.exitCode, vercelLink.stderr).toBe(0)
    expect(vercelLink.json).toMatchObject({ default: "cloudflare", hosts: ["cloudflare", "vercel"], link: { host: "vercel", project: { id: "prj_12HKQaOmR5t5Uy6vdcQsNIiZgHGB" } } })
    expect(vercelLink.stderr).toContain("Resources such as D1, KV, R2, and libSQL are separate on each host")
    const file = await readLink(root)
    expect(file).toMatchObject({
      default: "cloudflare",
      schemaVersion: 2,
      targets: {
        cloudflare: { account: { id: cloudflareAccount }, project: { name: "my-app" }, verified: true },
        vercel: { account: { id: "team_a1b2c3d4e5f6g7h8i9j0" }, project: { id: "prj_12HKQaOmR5t5Uy6vdcQsNIiZgHGB", name: "my-app" }, verified: true },
      },
    })

    const again = await runSetup<SetupLinkResult>(["link", "--host", "vercel", "--default", "--json"], root, env, { fetch: api().fetch })
    expect(again.stderr).toBe("")
    expect(again.json).toMatchObject({ default: "vercel", hosts: ["cloudflare", "vercel"] })
    expect(Object.keys((await readLink(root)).targets)).toEqual(["cloudflare", "vercel"])

    const status = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--offline", "--json"], root, env)
    expect(status.json).toMatchObject({ default: "vercel", link: { host: "vercel" }, targets: [{ host: "cloudflare" }, { host: "vercel" }] })
    expect((await runSetup(["status", "--offline"], root, env)).stdout).toContain("my-app on cloudflare in 023e105f4ecef8ad9ca31a8372d0c353; my-app on vercel in team_a1b2c3d4e5f6g7h8i9j0 (default)")

    expect((await runSetup(["unlink", "--host", "vercel", "--json"], root)).json).toMatchObject({ host: "vercel", removed: true })
    expect(await readLink(root)).toMatchObject({ default: "cloudflare", targets: { cloudflare: { project: { name: "my-app" } } } })
    expect(Object.keys((await readLink(root)).targets)).toEqual(["cloudflare"])
    expect((await runSetup(["unlink", "--host", "vercel", "--json"], root)).json).toMatchObject({ removed: false })
  })

  it("adds a target to a version 1 link file and writes version 2", async () => {
    const root = await cloudflareProject({
      ".vitehub/link.json": JSON.stringify({ account: { id: cloudflareAccount }, host: "cloudflare", linkedAt: "2026-11-01T00:00:00.000Z", project: { name: "old-worker" }, schemaVersion: 1, verified: true }),
      "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`),
    })
    const status = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--offline", "--json"], root, env)
    expect(status.json).toMatchObject({ default: "cloudflare", link: { host: "cloudflare", project: { name: "old-worker" } } })

    expect((await runSetup(["link", "--host", "vercel", "--json"], root, env, { fetch: api().fetch })).exitCode).toBe(0)
    expect(await readLink(root)).toEqual({
      default: "cloudflare",
      schemaVersion: 2,
      targets: {
        cloudflare: { account: { id: cloudflareAccount }, linkedAt: "2026-11-01T00:00:00.000Z", project: { name: "old-worker" }, verified: true },
        vercel: { account: { id: "team_a1b2c3d4e5f6g7h8i9j0" }, linkedAt: expect.any(String), project: { id: "prj_12HKQaOmR5t5Uy6vdcQsNIiZgHGB", name: "my-app" }, verified: true },
      },
    })
  })
})

describe("vitehub unlink", () => {
  it("removes the link file and is safe to run twice", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const api = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })
    await runSetup(["link", "--json"], root, { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }, { fetch: api.fetch })
    expect(await readLink(root)).toMatchObject({ targets: { cloudflare: { project: { name: "my-app" } } } })

    const first = await runSetup(["unlink", "--json"], root)
    expect(first).toMatchObject({ exitCode: 0, json: { file: ".vitehub/link.json", removed: true, schemaVersion: 1 } })
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
    expect((await runSetup(["unlink", "--json"], root)).json).toMatchObject({ removed: false })
    expect(api.requests).toHaveLength(1)
  })
})

describe("vitehub status with a link", () => {
  it("shows the link and the credential source, never the token", async () => {
    const root = await cloudflareProject({ "vite.config.ts": viteConfig(`{ host: "cloudflare", name: "my-app" }`) })
    const env = { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: TOKEN }

    const before = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--json"], root, env)
    expect(before.json.link).toBeNull()
    expect(before.json.credentials).toEqual({ accountId: cloudflareAccount, host: "cloudflare", ok: true, source: "env" })

    const api = hostApi({ [cloudflare.worker]: { fixture: "cloudflare-worker.json" } })
    await runSetup(["link", "--json"], root, env, { fetch: api.fetch })

    const after = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--json"], root, env)
    expect(after.json.link).toEqual({ account: { id: cloudflareAccount }, host: "cloudflare", project: { id: "e8f70fdbc8b1fb0b8ddb1af166186758", name: "my-app" }, verified: true })
    expect(after.stdout).not.toContain(TOKEN)

    const human = await runSetup(["status"], root, env)
    expect(human.stdout).toContain("my-app on cloudflare")
    expect(human.stdout).toContain("cloudflare (env)")
    expect(human.stdout).not.toContain(TOKEN)

    const wrangler = wranglerLogin([{ id: cloudflareAccount, name: "Demo Account" }])
    const fromCli = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--json"], root, {}, { runHostCli: wrangler.run })
    expect(fromCli.json.credentials).toEqual({ accountId: cloudflareAccount, host: "cloudflare", ok: true, source: "host-cli" })
    expect(fromCli.stdout).not.toContain(TOKEN)
  })

  it("reports a saved vercel login as host-cli credentials", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const runHostCli: HostCliRun = async (_command, args) => ({ exitCode: args.at(-1) === "whoami" ? 0 : 1, stdout: "saved-user\n" })

    const json = await runSetup<SetupStatus & SetupLinkStatus>(["status", "--json"], root, {}, { runHostCli })
    expect(json.json.credentials).toEqual({ host: "vercel", ok: true, source: "host-cli" })

    const human = await runSetup(["status"], root, {}, { runHostCli })
    expect(human.stdout).toContain("vercel (vercel login; deploy uses it. Set VERCEL_TOKEN for link checks, provision, and live status)")
    expect(human.stdout).not.toContain("missing: Set VERCEL_TOKEN")

    const offline = await runSetup<SetupLinkStatus>(["status", "--offline", "--json"], root, {}, { runHostCli })
    expect(offline.json.credentials).toMatchObject({ host: "vercel", missing: ["VERCEL_TOKEN"], ok: false })
  })

  it("reports the login as unknown, not missing, when the vercel login check times out", async () => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel", name: "my-app" }`) })
    const signals: (AbortSignal | undefined)[] = []
    const runHostCli: HostCliRun = async (_command, _args, options) => {
      signals.push(options.signal)
      return await new Promise(() => {})
    }

    const json = await runSetup<SetupLinkStatus>(["status", "--json"], root, {}, { runHostCli })
    expect(json.json.credentials).toMatchObject({ fix: expect.stringContaining("timed out"), host: "vercel", ok: false, unknown: "timeout" })

    const human = await runSetup(["status"], root, {}, { runHostCli })
    expect(human.stdout).toMatch(/^credentials +unknown: The vercel login check timed out/mu)
    expect(human.stdout).not.toContain("missing: Set VERCEL_TOKEN")
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true])
  }, 20_000)

  it("reports null credentials on the Node host and the fix when they are missing", async () => {
    const node = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig("{ kv: true }") })
    expect((await runSetup<SetupLinkStatus>(["status", "--json"], node)).json).toMatchObject({ credentials: null, link: null })

    const vercel = await createProject({ "package.json": pnpmManifest, "vite.config.ts": viteConfig(`{ host: "vercel" }`) })
    expect((await runSetup<SetupLinkStatus>(["status", "--json"], vercel)).json.credentials).toMatchObject({ host: "vercel", missing: ["VERCEL_TOKEN"], ok: false })
  })
})
