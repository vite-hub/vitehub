import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { beforeEach, describe, expect, it } from "vitest"

import { describeHostCredentials, resolveHostCredentials, runHostCli } from "../src/host-credentials.ts"
import { resolveCloudflareProvisionConfig, resolveVercelProvisionConfig } from "../src/provision.ts"
import { tempDirSync, writeFilesSync } from "./support/temp.ts"

const fakeWrangler = fileURLToPath(new URL("./fixtures/wrangler/fake-wrangler.mjs", import.meta.url))

const isolatedFlags = ["--env-file", ".env", "--config", "wrangler.json"]

describe.skipIf(process.platform === "win32")("host credentials", () => {
  let dir: string
  let log: string

  beforeEach(() => {
    dir = tempDirSync("vitehub-host-credentials-")
    log = join(dir, "wrangler.log")
    writeFileSync(log, "")
  })

  function installFakeWrangler() {
    const bin = join(dir, "wrangler")
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fakeWrangler}" "$@"\n`)
    chmodSync(bin, 0o755)
    installLocalWrangler()
  }

  function installLocalWrangler() {
    writeFilesSync(join(dir, "node_modules", "wrangler"), {
      "package.json": JSON.stringify({ name: "wrangler", bin: { wrangler: "cli.mjs" } }),
      "cli.mjs": `import ${JSON.stringify(pathToFileURL(fakeWrangler).href)}\n`,
    })
  }

  function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { FAKE_WRANGLER_LOG: log, HOME: dir, PATH: dir, ...extra }
  }

  function calls(): string[][] {
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as string[])
  }

  it("prefers environment variables over the wrangler login", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env({ CLOUDFLARE_ACCOUNT_ID: " env-account ", CLOUDFLARE_API_TOKEN: " env-token " }) })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "env", token: "env-token", accountId: "env-account" })
    expect(calls()).toEqual([])
  })

  it("cancels a credential CLI at the caller's deadline", async () => {
    await expect(runHostCli(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      env: {},
      signal: AbortSignal.timeout(100),
    })).rejects.toMatchObject({ name: "AbortError" })
  })

  it("leaves account discovery to the env token when no account is set", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env({ CLOUDFLARE_API_TOKEN: "env-token" }) })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "env", token: "env-token" })
    expect(calls()).toEqual([])
  })

  it("uses the wrangler login when the token env var is missing", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env() })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it("keeps an env account id with a wrangler token", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env({ CLOUDFLARE_ACCOUNT_ID: "env-account" }) })

    expect(result).toMatchObject({ ok: true, source: "host-cli", accountId: "env-account" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags]])
  })

  it.each([".env", ".env.local"])("uses project-local Wrangler without a global executable and ignores %s", async (file) => {
    installLocalWrangler()
    writeFileSync(join(dir, file), "CLOUDFLARE_API_TOKEN=project-token\n")

    const result = await resolveHostCredentials("cloudflare", { cwd: dir, env: env({ FAKE_WRANGLER_MODE: "project-state" }) })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it("uses a hoisted, symlinked project Wrangler", async () => {
    const pkg = writeFilesSync(join(dir, "store", "wrangler"), {
      "package.json": JSON.stringify({ name: "wrangler", bin: "cli.mjs" }),
      "cli.mjs": `import ${JSON.stringify(pathToFileURL(fakeWrangler).href)}\n`,
    })
    const app = join(dir, "packages", "app")
    mkdirSync(app, { recursive: true })
    mkdirSync(join(dir, "node_modules"))
    symlinkSync(pkg, join(dir, "node_modules", "wrangler"), "dir")

    const result = await resolveHostCredentials("cloudflare", { cwd: app, env: env() })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it.each([".env", ".env.local"])("ignores project %s credentials during login discovery", async (file) => {
    installFakeWrangler()
    writeFileSync(join(dir, file), "CLOUDFLARE_API_TOKEN=project-token\n")

    const context = { cwd: dir, env: env({ FAKE_WRANGLER_MODE: "project-state" }) }
    const result = await resolveHostCredentials("cloudflare", context)
    const fromEnv = await resolveHostCredentials("cloudflare", { ...context, env: { ...context.env, CLOUDFLARE_API_TOKEN: "env-token" } })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(fromEnv).toEqual({ ok: true, host: "cloudflare", source: "env", token: "env-token" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it("uses PATH instead of Wrangler available only through NODE_PATH", () => {
    installFakeWrangler()
    const external = join(dir, "global_modules", "wrangler")
    mkdirSync(external, { recursive: true })
    writeFileSync(join(external, "package.json"), JSON.stringify({ name: "wrangler", bin: "cli.mjs" }))
    writeFileSync(join(external, "cli.mjs"), "process.exit(1)\n")
    const source = new URL("../src/host-credentials.ts", import.meta.url).href
    const output = execFileSync(process.execPath, ["--input-type=module", "--eval", `
      import { resolveHostCredentials, runHostCli } from ${JSON.stringify(source)}
      console.log(JSON.stringify(await resolveHostCredentials("cloudflare", { cwd: ${JSON.stringify(dir)}, env: process.env })))
    `], { env: env({ NODE_PATH: join(dir, "global_modules") }), encoding: "utf8" })

    expect(JSON.parse(output)).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it.each([".env", ".env.local"])("ignores project %s for both commands", async (envFile) => {
    installFakeWrangler()
    writeFileSync(join(dir, envFile), "CLOUDFLARE_API_TOKEN=project-token\n")
    const workingDirectories: string[] = []
    const suppliedEnv = env({ FAKE_WRANGLER_MODE: "project-state" })
    const result = await resolveHostCredentials("cloudflare", {
      cwd: dir,
      env: suppliedEnv,
      run: (command, args, options) => {
        workingDirectories.push(options.cwd!)
        expect(options.env).toEqual(suppliedEnv)
        return runHostCli(command, args, options)
      },
    })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
    expect(workingDirectories).toHaveLength(2)
    for (const cwd of workingDirectories) {
      expect(cwd).not.toBe(dir)
      expect(existsSync(cwd)).toBe(false)
    }
  })

  it("ignores project config when reading the CLI login", async () => {
    installFakeWrangler()
    writeFileSync(join(dir, "wrangler.json"), "invalid project config")
    const result = await resolveHostCredentials("cloudflare", { cwd: dir, env: env({ FAKE_WRANGLER_MODE: "project-state" }) })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "fake-oauth-token-from-wrangler", accountId: "fake-account-id" })
  })

  it("does not read project config or Wrangler accounts for a supplied token", async () => {
    installFakeWrangler()
    writeFileSync(join(dir, "wrangler.json"), "invalid project config")
    const result = await resolveHostCredentials("cloudflare", { cwd: dir, env: env({ CLOUDFLARE_API_TOKEN: "env-token", FAKE_WRANGLER_MODE: "project-state" }) })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "env", token: "env-token" })
    expect(calls()).toEqual([])
  })

  it("preserves an ancestor's Wrangler profile while ignoring project env and config", async () => {
    installFakeWrangler()
    const project = join(dir, "project")
    const cwd = writeFilesSync(join(project, "nested"), {
      ".env": "CLOUDFLARE_API_TOKEN=project-token\n",
      ".env.local": "CLOUDFLARE_API_TOKEN=project-token\n",
      "wrangler.json": "invalid project config",
    })

    const result = await resolveHostCredentials("cloudflare", {
      cwd,
      env: env({ FAKE_WRANGLER_MODE: "project-state", FAKE_WRANGLER_PROFILE_DIRECTORY: project }),
    })

    expect(result).toEqual({ ok: true, host: "cloudflare", source: "host-cli", token: "bound-profile-token", accountId: "bound-profile-account" })
    expect(calls()).toEqual([["auth", "token", "--json", ...isolatedFlags], ["whoami", "--json", ...isolatedFlags]])
  })

  it("does not treat a Global API Key as a bearer token", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env({ FAKE_WRANGLER_MODE: "api-key" }) })

    expect(result).toMatchObject({ ok: false, missing: ["CLOUDFLARE_API_TOKEN"] })
  })

  it("returns the login fix when wrangler is not logged in", async () => {
    installFakeWrangler()
    const result = await resolveHostCredentials("cloudflare", { env: env({ FAKE_WRANGLER_MODE: "logged-out" }) })

    expect(result).toEqual({
      ok: false,
      host: "cloudflare",
      missing: ["CLOUDFLARE_API_TOKEN"],
      fix: "Install Wrangler in the project and run `npx wrangler login`, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
    })
  })

  it("says that wrangler did not answer when it is stopped at the time limit", async () => {
    const result = await resolveHostCredentials("cloudflare", { env: env(), run: async () => ({ exitCode: null, timedOut: true, stdout: "" }) })

    expect(result).toEqual({
      ok: false,
      host: "cloudflare",
      missing: [],
      unknown: "timeout",
      fix: "Wrangler did not answer in 30 seconds, so its login was not read. Run the command again, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
    })
  })

  it("does not report a timeout when a signal stops Wrangler before the deadline", async () => {
    const run = () => runHostCli(process.execPath, ["-e", "process.kill(process.pid)"], { env: env() })
    const result = await resolveHostCredentials("cloudflare", { env: env(), run })
    expect(result).toMatchObject({ ok: false, fix: expect.stringContaining("wrangler login") })
  })

  it("returns the login fix when wrangler is not installed", async () => {
    const result = await resolveHostCredentials("cloudflare", { env: env() })

    expect(result).toMatchObject({ ok: false, host: "cloudflare", fix: expect.stringContaining("wrangler login") })
  })

  it("reads Vercel, Netlify, and Deno credentials from env vars only", async () => {
    installFakeWrangler()

    await expect(resolveHostCredentials("vercel", { env: env({ VERCEL_TOKEN: "v", VERCEL_ORG_ID: "org" }) })).resolves.toEqual({ ok: true, host: "vercel", source: "env", token: "v", teamId: "org" })
    await expect(resolveHostCredentials("vercel", { env: env({ VERCEL_TOKEN: "v", VERCEL_ORG_ID: "org", VERCEL_TEAM_ID: "team" }) })).resolves.toMatchObject({ teamId: "team" })
    await expect(resolveHostCredentials("netlify", { env: env({ NETLIFY_AUTH_TOKEN: "n" }) })).resolves.toEqual({ ok: true, host: "netlify", source: "env", token: "n" })
    await expect(resolveHostCredentials("deno", { env: env({ DENO_DEPLOY_TOKEN: "d" }) })).resolves.toEqual({ ok: true, host: "deno", source: "env", token: "d" })
    await expect(resolveHostCredentials("vercel", { env: env() })).resolves.toMatchObject({ ok: false, missing: ["VERCEL_TOKEN"] })
    await expect(resolveHostCredentials("netlify", { env: env() })).resolves.toMatchObject({ ok: false, missing: ["NETLIFY_AUTH_TOKEN"] })
    await expect(resolveHostCredentials("deno", { env: env() })).resolves.toMatchObject({ ok: false, missing: ["DENO_DEPLOY_TOKEN"] })
    expect(calls()).toEqual([])
  })

  it("never returns or prints a token in descriptions", async () => {
    installFakeWrangler()
    const fromCli = await describeHostCredentials("cloudflare", { env: env() })
    const fromEnv = await describeHostCredentials("vercel", { env: env({ VERCEL_TOKEN: "secret-vercel-token" }) })
    const missing = await describeHostCredentials("netlify", { env: env() })
    const output = JSON.stringify([fromCli, fromEnv, missing])

    expect(fromCli).toEqual({ ok: true, host: "cloudflare", source: "host-cli", accountId: "fake-account-id" })
    expect(output).not.toContain("fake-oauth-token-from-wrangler")
    expect(output).not.toContain("secret-vercel-token")
    expect(output).not.toContain("token\":")
  })

  it("keeps the provision env contract", () => {
    expect(resolveCloudflareProvisionConfig({ CLOUDFLARE_API_TOKEN: "t" })).toBeUndefined()
    expect(resolveCloudflareProvisionConfig({ CLOUDFLARE_ACCOUNT_ID: "a" })).toBeUndefined()
    expect(resolveCloudflareProvisionConfig({ CLOUDFLARE_ACCOUNT_ID: " a ", CLOUDFLARE_API_TOKEN: " t " })).toEqual({ accountId: "a", token: "t" })
    expect(resolveVercelProvisionConfig({ VERCEL_TOKEN: " " })).toBeUndefined()
    expect(resolveVercelProvisionConfig({ VERCEL_TOKEN: "t", VERCEL_ORG_ID: "org" })).toEqual({ token: "t", teamId: "org" })
  })
})
