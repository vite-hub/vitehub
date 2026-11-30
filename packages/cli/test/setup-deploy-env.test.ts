import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, link, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { constants } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { parseEnv } from "node:util"

import { describe, expect, it } from "vitest"

import { buildOutput, builtProject, cliProcess, expectNoLeak, fakeHosts } from "./setup-deploy-helpers.ts"
import { runSetup } from "./setup-helpers.ts"

import type { SetupDeployOutput, SetupError, SetupMissing } from "../src/setup/index.ts"

type DeployJson = SetupDeployOutput & { error?: SetupError, missing?: SetupMissing[], rerun?: string }
type Host = "cloudflare" | "vercel"

const canary = "canary-5e1d9b7c3a"
const previewCanary = "preview-canary-8b2f4d"
const tokens = ["cf-token-1", "vercel-token-1"]
const hostEnv: Record<Host, NodeJS.ProcessEnv> = {
  cloudflare: { CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_API_TOKEN: "cf-token-1" },
  vercel: { VERCEL_TEAM_ID: "team_1", VERCEL_TOKEN: "vercel-token-1" },
}
const outputDirs: Record<Host, string> = { cloudflare: ".output", vercel: ".vercel/output" }
const links = {
  cloudflare: { account: { id: "acc-1" }, project: { name: "my-app" }, verified: true, linkedAt: "" },
  vercel: { account: { id: "team_1" }, project: { id: "prj_1", name: "my-app" }, verified: true, linkedAt: "" },
}

const apiKey = { path: "env.server.apiKey", names: ["API_KEY"], required: true, secret: true, hasDefault: false }
const sentry = { path: "env.server.sentryDsn", names: ["SENTRY_DSN"], required: false, secret: false, hasDefault: false }
const appSecret = { names: ["VITEHUB_SECRET"], required: true, secret: true, hasDefault: false, owners: ["vite-hub"] }

async function project(host: Host, env: readonly object[], options: { linked?: boolean, deployCommand?: string, files?: Record<string, string> } = {}): Promise<string> {
  return await builtProject(host, {
    ...(options.deployCommand ? buildOutput(host, options.deployCommand) : {}),
    [`${outputDirs[host]}/deployment.json`]: JSON.stringify({ env, host, identity: { name: "my-app", source: "package" } }),
    ".gitignore": ".output\n.vercel\n.vitehub\n.env*\n",
    ...(options.linked === false ? {} : { ".vitehub/link.json": JSON.stringify({ default: host, schemaVersion: 2, targets: { [host]: links[host] } }) }),
    ...options.files,
  })
}

async function seed(env: NodeJS.ProcessEnv, state: object): Promise<void> {
  await writeFile(env.FAKE_HOST_STATE!, JSON.stringify({ deploys: 0, secrets: {}, ...state }))
}

function deploy(args: string[], root: string, env: NodeJS.ProcessEnv) {
  return runSetup<DeployJson>(["deploy", "--no-build", "--yes", ...args, "--json"], root, env)
}

describe("vitehub deploy checks Server Env", () => {
  const migratingDeploy = "npx wrangler d1 migrations apply DB --remote --config ./server/wrangler.json && npx wrangler deploy --config ./server/wrangler.json"

  it("fails before any host write when a required name is on neither the host nor a local value", async () => {
    const root = await project("cloudflare", [apiKey, sentry], { deployCommand: migratingDeploy })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode).toBe(2)
    expect(result.json.error).toMatchObject({ code: "SETUP_DEPLOY_ENV_MISSING", fix: expect.stringContaining("vitehub env push --host cloudflare") })
    expect(result.json.error?.why).toContain("API_KEY (env.server.apiKey)")
    expect(result.json.missing).toEqual([{ field: "API_KEY" }])
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
    expect(await hosts.state()).toMatchObject({ deploys: 0, secrets: {} })

    const vercelRoot = await project("vercel", [apiKey])
    const vercel = await fakeHosts(hostEnv.vercel)
    const failed = await deploy([], vercelRoot, vercel.env)
    expect(failed.json.error?.code).toBe("SETUP_DEPLOY_ENV_MISSING")
    expect((await vercel.calls()).map(call => call.argv.slice(0, 2))).toEqual([["env", "ls"]])
  })

  it("refuses unsafe Cloudflare inheritance, then re-supplies the stage value and warns once for an optional name", async () => {
    const root = await project("cloudflare", [apiKey, sentry])
    const hosts = await fakeHosts(hostEnv.cloudflare)
    await seed(hosts.env, { secrets: { API_KEY: "x" } })
    const unsafe = await deploy([], root, hosts.env)
    expect(unsafe.exitCode).toBe(2)
    expect(unsafe.json.error?.code).toBe("SETUP_DEPLOY_ENV_STAGE_UNSAFE")
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])

    const result = await deploy([], root, { ...hosts.env, API_KEY: canary })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.env).toEqual({ checked: ["API_KEY", "SENTRY_DSN"], missing: [{ names: ["SENTRY_DSN"], path: "env.server.sentryDsn", secret: false }], pushed: ["API_KEY"], stage: "production" })
    expect(result.stderr.split("\n").filter(line => line.startsWith("Warning:"))).toEqual(["Warning: optional env not set on cloudflare: SENTRY_DSN (env.server.sentryDsn)."])
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [canary])
  })

  it("preserves production A across preview B and an ordinary production C", async () => {
    const root = await project("cloudflare", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n`, ".env.preview": `API_KEY=${previewCanary}\n` } })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    expect((await deploy([], root, hosts.env)).exitCode).toBe(0)
    expect(await hosts.state()).toMatchObject({ secrets: { API_KEY: canary }, uploadedSecrets: { API_KEY: canary } })
    expect((await deploy(["--preview", "--push-env"], root, hosts.env)).exitCode).toBe(0)
    expect(await hosts.state()).toMatchObject({ secrets: { API_KEY: canary }, uploadedSecrets: { API_KEY: previewCanary } })
    const production = await deploy([], root, hosts.env)
    expect(production.exitCode, production.stderr).toBe(0)
    expect(await hosts.state()).toMatchObject({ secrets: { API_KEY: canary }, uploadedSecrets: { API_KEY: canary } })
    expectNoLeak(await hosts.calls(), production.stdout + production.stderr, [canary, previewCanary])
  })

  it("refuses inheritance of undeclared and optional secrets", async () => {
    for (const entries of [[sentry], [apiKey, sentry]]) {
      const root = await project("cloudflare", entries)
      const hosts = await fakeHosts(hostEnv.cloudflare)
      await seed(hosts.env, { secrets: { UNDECLARED_TOKEN: canary } })
      const result = await deploy(["--preview"], root, hosts.env)
      expect(result.json.error?.code).toBe("SETUP_DEPLOY_ENV_STAGE_UNSAFE")
      expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
    }
  })

  it("uploads local values to Cloudflare with the version in a JSON secrets file that is mode 600 and removed after", async () => {
    const root = await project("cloudflare", [apiKey, sentry], {
      files: { ".env.production": `API_KEY=${canary}\nSENTRY_DSN=https://sentry.example\n`, ".env.preview": `API_KEY=${previewCanary}\n` },
    })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    const calls = await hosts.calls()
    expect(calls.map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"], ["deploy", "--config"]])
    const call = calls[1]!
    const file = call.argv[call.argv.indexOf("--secrets-file") + 1]!
    expect(call.secretsFile).toEqual({ mode: 0o600, path: file, values: { API_KEY: canary, SENTRY_DSN: "https://sentry.example" } })
    expect(file.endsWith(".json")).toBe(true)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(dirname(file))).toBe(false)
    expect(calls.some(item => item.argv[1] === "put")).toBe(false)
    expect(result.json.env).toMatchObject({ missing: [], pushed: ["API_KEY", "SENTRY_DSN"], stage: "production" })
    expectNoLeak(calls, result.stdout + result.stderr, [...tokens, canary, previewCanary])
    expect(result.stderr).toContain("Setting API_KEY on cloudflare with the new version from .env.production.")
  })

  it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)("removes the secrets file and stops Wrangler when %s interrupts the deploy", async (signal) => {
    const root = await project("cloudflare", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n` } })
    const hosts = await fakeHosts({ ...hostEnv.cloudflare, FAKE_HOST_HANG: "wrangler deploy" })
    const cli = cliProcess(["deploy", "--no-build", "--no-provision", "--yes", "--json"], root, hosts.env)
    let call: Awaited<ReturnType<typeof hosts.calls>>[number] | undefined
    let ended: Awaited<typeof cli.exited> | undefined
    void cli.exited.then(result => { ended = result })
    for (let tries = 0; !call && !ended && tries < 100; tries++) {
      call = (await hosts.calls()).find(item => item.argv[0] === "deploy")
      if (!call) await new Promise(resolve => setTimeout(resolve, 50))
    }
    try {
      expect(call?.secretsFile, JSON.stringify(ended)).toMatchObject({ mode: 0o600, values: { API_KEY: canary } })
      process.kill(cli.pid, signal)
      const exited = await cli.exited

      expect(exited.code, exited.stderr).toBe(128 + constants.signals[signal])
      expect(existsSync(call!.secretsFile!.path)).toBe(false)
      expect(existsSync(dirname(call!.secretsFile!.path))).toBe(false)
      expect(() => process.kill(call!.pid, 0)).toThrow()
      expectNoLeak(await hosts.calls(), exited.stdout + exited.stderr, [canary])
    }
    finally {
      for (const pid of [cli.pid, call?.pid]) {
        try {
          if (pid) process.kill(pid, "SIGKILL")
        }
        catch {}
      }
      if (call?.secretsFile) await rm(dirname(call.secretsFile.path), { force: true, recursive: true })
    }
  })

  it("uploads the preview stage with `wrangler versions upload` and leaves production values alone", async () => {
    const root = await project("cloudflare", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n`, ".env.preview": `API_KEY=${previewCanary}\n` } })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy(["--preview"], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    const call = (await hosts.calls())[1]!
    expect(call.argv.slice(0, 2)).toEqual(["versions", "upload"])
    const file = call.argv[call.argv.indexOf("--secrets-file") + 1]!
    expect(call.secretsFile).toEqual({ mode: 0o600, path: file, values: { API_KEY: previewCanary } })
    expect(existsSync(file)).toBe(false)
    expect(result.json.env).toMatchObject({ pushed: ["API_KEY"], stage: "preview" })
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [canary, previewCanary])
  })

  it("sets missing names from local values, and --push-env also replaces names the host has, before the deploy", async () => {
    const root = await project("vercel", [apiKey, sentry], { files: { ".env.production": `API_KEY=${canary}\nSENTRY_DSN=https://sentry.example\n` } })
    const hosts = await fakeHosts(hostEnv.vercel)
    await seed(hosts.env, { vercel: { production: { API_KEY: "old" } } })
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 3))).toEqual([["env", "ls", "--environment"], ["env", "add", "SENTRY_DSN"], ["deploy", "--prebuilt", "--yes"]])
    expect(result.json.env.pushed).toEqual(["SENTRY_DSN"])

    const replaced = await fakeHosts(hostEnv.vercel)
    await seed(replaced.env, { vercel: { production: { API_KEY: "old" } } })
    const pushed = await deploy(["--push-env"], root, replaced.env)

    expect(pushed.exitCode, pushed.stderr).toBe(0)
    const calls = await replaced.calls()
    expect(calls.map(call => [...call.argv.slice(0, 3), call.stdin])).toEqual([
      ["env", "ls", "--environment", ""],
      ["env", "add", "API_KEY", canary],
      ["env", "add", "SENTRY_DSN", "https://sentry.example"],
      ["deploy", "--prebuilt", "--yes", ""],
    ])
    expect(calls[1]!.argv).toContain("--sensitive")
    expect(pushed.json.env).toMatchObject({ pushed: ["API_KEY", "SENTRY_DSN"], stage: "production" })
    expect(pushed.stderr).toContain("Setting API_KEY on vercel from .env.production, replaced.")
    expectNoLeak(calls, pushed.stdout + pushed.stderr, [...tokens, canary])
    expect(JSON.stringify(pushed.json)).not.toContain(canary)
  })

  it("refuses a secret from an env file that git tracks, before any host write", async () => {
    const root = await project("vercel", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n` } })
    execFileSync("git", ["init", "-q"], { cwd: root })
    execFileSync("git", ["add", "-f", ".env.production"], { cwd: root })
    const hosts = await fakeHosts(hostEnv.vercel)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_ENV_FILE_TRACKED")
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["env", "ls"]])
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [canary])
  })

  it("decrypts a tracked dotenvx value before the upload, and fails before any host write without the key", async () => {
    const encrypted = `DOTENV_PUBLIC_KEY_PRODUCTION="03c7b1a9970356dfd0c1fa6d34b3d05c06e26f636fc6f6855bce6144c44f06f55e"
VITEHUB_SECRET=encrypted:BMVu6gxTAq7ZigF6OBa/OVUquNfCeDVa3DMuUeuiX8lhpJrI2+Bm+jguUWOaFZottMvcB7tajL79HiGXWwwgSxVino5Hdjy3hfeOT20gycBhZwSFlTHKdeeELYQl69v3rx1lLBfjyjn/hirIORxpH+olOqg=
`
    const privateKey = "bdef9133803342d7416abc3655c313601e331f26f375fdbe9662e942af23a50d"
    const plaintext = "canary-7f3a9c1e5b2d"
    const root = await project("cloudflare", [appSecret], { deployCommand: migratingDeploy, files: { ".env.production": encrypted } })
    execFileSync("git", ["init", "-q"], { cwd: root })
    execFileSync("git", ["add", "-f", ".env.production"], { cwd: root })

    const hosts = await fakeHosts(hostEnv.cloudflare)
    const missingKey = await deploy([], root, hosts.env)
    expect(missingKey.exitCode).toBe(2)
    expect(missingKey.json.error?.code).toBe("SETUP_ENV_PRIVATE_KEY_MISSING")
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
    expect(await hosts.state()).toMatchObject({ deploys: 0, secrets: {} })

    const result = await deploy([], root, { ...hosts.env, DOTENV_PRIVATE_KEY_PRODUCTION: privateKey })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.env?.pushed).toEqual(["VITEHUB_SECRET"])
    expect(result.stderr).toContain("Setting VITEHUB_SECRET on cloudflare with the new version from .env.production, decrypted.")
    expect(await hosts.state()).toMatchObject({ uploadedSecrets: { VITEHUB_SECRET: plaintext } })
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [plaintext, privateKey])
  })

  it.each(["$BASE", "${BASE.KEY}", "${DOLLAR}BASE"])("refuses %s from a tracked file, or an unignored file, before any host write", async (reference) => {
    const root = await project("cloudflare", [apiKey], { files: { ".env": `BASE=${canary}\nBASE.KEY=${canary}\n`, ".env.production": `DOLLAR=$\nAPI_KEY=${reference}\n` } })
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env: { ...process.env, LC_ALL: "C" } })
    git("init", "-q")
    git("add", "-f", ".env")
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const expanded = await deploy([], root, hosts.env)
    expect(expanded.exitCode).toBe(3)
    expect(expanded.json.error).toMatchObject({ code: "SETUP_ENV_FILE_TRACKED", fix: expect.stringContaining("git rm --cached .env") })
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])

    git("rm", "-q", "--cached", ".env")
    await writeFile(join(root, ".gitignore"), ".output\n.vitehub\n")
    const unignored = await deploy([], root, hosts.env)
    expect(unignored.exitCode).toBe(3)
    expect(unignored.json.error?.code).toBe("SETUP_ENV_FILE_NOT_IGNORED")
    expect(await hosts.state()).toMatchObject({ deploys: 0 })
    expectNoLeak(await hosts.calls(), expanded.stdout + expanded.stderr + unignored.stdout + unignored.stderr, [canary])
  })

  it("uploads the values of the envDir that the build recorded", async () => {
    const root = await project("cloudflare", [apiKey], {
      files: {
        ".env.production": "API_KEY=from-the-root\n",
        "config/.env.production": `API_KEY=${canary}\n`,
        ".output/deployment.json": JSON.stringify({ env: [apiKey], envDir: "../config", host: "cloudflare", identity: { name: "my-app", source: "package" } }),
      },
    })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)
    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).find(call => call.argv[0] === "deploy")?.secretsFile?.values).toEqual({ API_KEY: canary })
    expect(result.stderr).toContain("Setting API_KEY on cloudflare with the new version from config/.env.production.")
  })

  it("generates a missing VITEHUB_SECRET with --yes, keeps it in .env.production.local, and the next deploy reuses it", async () => {
    const root = await project("cloudflare", [appSecret])
    execFileSync("git", ["init", "-q"], { cwd: root })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    const call = (await hosts.calls())[1]!
    const value = call.secretsFile?.values?.VITEHUB_SECRET ?? ""
    expect(Buffer.from(value, "base64")).toHaveLength(32)
    expect(result.json.env).toMatchObject({ generated: ["VITEHUB_SECRET"], pushed: ["VITEHUB_SECRET"] })
    expect(result.stderr).toContain("Generated VITEHUB_SECRET, saved it in .env.production.local, and set it on cloudflare.")
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [value])
    expect(JSON.stringify(result.json)).not.toContain(value)
    expect((await hosts.state()).secrets.VITEHUB_SECRET).toBe(value)
    const kept = join(root, ".env.production.local")
    expect(parseEnv(await readFile(kept, "utf8"))).toEqual({ VITEHUB_SECRET: value })
    expect((await stat(kept)).mode & 0o777).toBe(0o600)

    const second = await deploy([], root, hosts.env)
    expect(second.exitCode, second.stderr).toBe(0)
    expect(second.json.env).toMatchObject({ pushed: ["VITEHUB_SECRET"] })
    expect(second.json.env.generated).toBeUndefined()
    expect(second.stderr).toContain("Setting VITEHUB_SECRET on cloudflare with the new version from .env.production.local, replaced.")
    expect((await hosts.calls()).at(-1)?.secretsFile?.values).toEqual({ VITEHUB_SECRET: value })
    expectNoLeak(await hosts.calls(), second.stdout + second.stderr, [value])
  })

  it.skipIf(process.platform === "win32").each([
    ["symlink", symlink],
    ["hard link", link],
  ] as const)("does not save a generated secret through a %s to a tracked file", async (_kind, createLink) => {
    const contents = "OTHER=value\n"
    const root = await project("cloudflare", [appSecret], { files: { "shared.env": contents } })
    execFileSync("git", ["init", "-q"], { cwd: root })
    execFileSync("git", ["add", "shared.env"], { cwd: root })
    const target = join(root, "shared.env")
    await createLink(target, join(root, ".env.production.local"))
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_ENV_FILE_UNSAFE" })
    expect(await readFile(target, "utf8")).toBe(contents)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
  })

  it.skipIf(process.platform === "win32")("makes an existing local env file private without losing other values", async () => {
    const root = await project("cloudflare", [appSecret], { files: { ".env.production.local": "OTHER=value" } })
    execFileSync("git", ["init", "-q"], { cwd: root })
    const kept = join(root, ".env.production.local")
    await chmod(kept, 0o644)
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await stat(kept)).mode & 0o777).toBe(0o600)
    expect(parseEnv(await readFile(kept, "utf8"))).toEqual({ OTHER: "value", VITEHUB_SECRET: (await hosts.state()).secrets.VITEHUB_SECRET })
  })

  it.each([true, false])("verifies Git ignores the file in an initially missing envDir (ignored: %s)", async (ignored) => {
    const root = await project("cloudflare", [appSecret], {
      files: {
        ".gitignore": `.output\n.vitehub\n${ignored ? "/config/nested/.env.production.local\n" : ""}`,
        ".output/deployment.json": JSON.stringify({ env: [appSecret], envDir: "../config/nested", host: "cloudflare", identity: { name: "my-app", source: "package" } }),
      },
    })
    execFileSync("git", ["init", "-q"], { cwd: root })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)
    const kept = join(root, "config/nested/.env.production.local")

    if (ignored) {
      expect(result.exitCode, result.stderr).toBe(0)
      expect(parseEnv(await readFile(kept, "utf8"))).toEqual({ VITEHUB_SECRET: (await hosts.state()).secrets.VITEHUB_SECRET })
      return
    }

    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_ENV_FILE_NOT_IGNORED", fix: expect.stringContaining("config/nested/.env.production.local") })
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
    expect(existsSync(kept)).toBe(false)
  })

  it("sets each missing prefix member that the host lacks, even when the host has another member", async () => {
    const prefixed = { names: [], prefix: "CFG_", required: true, secret: true, hasDefault: false, owners: ["config"] }
    const root = await project("vercel", [prefixed], { files: { ".env.production": `CFG_B=${canary}\n` } })
    const hosts = await fakeHosts(hostEnv.vercel)
    await seed(hosts.env, { vercel: { production: { CFG_A: "on-host" } } })
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).map(call => [...call.argv.slice(0, 3), call.stdin])).toEqual([
      ["env", "ls", "--environment", ""],
      ["env", "add", "CFG_B", canary],
      ["deploy", "--prebuilt", "--yes", ""],
    ])
    expect(result.json.env.pushed).toEqual(["CFG_B"])

    const aliased = { path: "env.server.github.token", names: ["VITEHUB_GITHUB_TOKEN", "GITHUB_TOKEN"], required: true, secret: true, hasDefault: false }
    const aliasRoot = await project("vercel", [aliased], { files: { ".env.production": `VITEHUB_GITHUB_TOKEN=${canary}\n` } })
    const alias = await fakeHosts(hostEnv.vercel)
    await seed(alias.env, { vercel: { production: { GITHUB_TOKEN: "on-host" } } })
    const kept = await deploy([], aliasRoot, alias.env)
    expect(kept.exitCode, kept.stderr).toBe(0)
    expect(kept.json.env.pushed).toEqual([])
    expect((await alias.calls()).some(call => call.argv[1] === "add")).toBe(false)
  })

  it("counts the plain vars of the Wrangler config as set, and never uploads them as secrets", async () => {
    const publicUrl = { path: "env.server.publicUrl", names: ["PUBLIC_URL"], required: true, secret: false, hasDefault: false }
    const root = await project("cloudflare", [publicUrl, apiKey], {
      files: {
        ".output/server/wrangler.json": JSON.stringify({ main: "index.mjs", name: "my-app", vars: { PUBLIC_URL: "https://my-app.example" } }),
        ".env.production": `API_KEY=${canary}\nPUBLIC_URL=https://local.example\n`,
      },
    })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls())[1]!.secretsFile?.values).toEqual({ API_KEY: canary })
    expect(result.json.env).toMatchObject({ missing: [], pushed: ["API_KEY"] })

    const withoutValue = await project("cloudflare", [publicUrl], {
      files: { ".output/server/wrangler.json": JSON.stringify({ main: "index.mjs", name: "my-app", vars: { PUBLIC_URL: "https://my-app.example" } }) },
    })
    const plain = await fakeHosts(hostEnv.cloudflare)
    const deployed = await deploy([], withoutValue, plain.env)
    expect(deployed.exitCode, deployed.stderr).toBe(0)
    expect(deployed.json.env).toMatchObject({ missing: [], pushed: [] })
  })

  it("keeps plain vars that were set in the Cloudflare dashboard", async () => {
    const root = await project("cloudflare", [sentry])
    const hosts = await fakeHosts(hostEnv.cloudflare)
    await seed(hosts.env, { vars: { FEATURE_FLAG: "on" } })
    const result = await deploy([], root, hosts.env)
    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls())[1]!.argv).toContain("--keep-vars")
    expect(await hosts.state()).toMatchObject({ vars: { FEATURE_FLAG: "on" } })

    const preview = await deploy(["--preview"], root, hosts.env)
    expect(preview.exitCode, preview.stderr).toBe(0)
    expect((await hosts.calls()).at(-1)!.argv.slice(0, 2)).toEqual(["versions", "upload"])
    expect(await hosts.state()).toMatchObject({ vars: { FEATURE_FLAG: "on" } })
  })

  it("does not count a Netlify variable without Functions scope as set", async () => {
    const root = await builtProject("netlify", {
      ".netlify/deployment.json": JSON.stringify({ env: [apiKey], host: "netlify", identity: { name: "my-app", source: "package" } }),
      ".vitehub/link.json": JSON.stringify({ default: "netlify", schemaVersion: 2, targets: { netlify: { account: { id: "acct-1" }, project: { id: "site-1", name: "my-app" }, verified: true, linkedAt: "" } } }),
    })
    const hosts = await fakeHosts({ NETLIFY_AUTH_TOKEN: "netlify-token-1" })
    await seed(hosts.env, { netlify: { production: { API_KEY: "build-only" } }, netlifyScopes: { API_KEY: ["builds"] } })
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode).toBe(2)
    expect(result.json.error?.code).toBe("SETUP_DEPLOY_ENV_MISSING")
    expect((await hosts.calls()).map(call => call.argv)).toEqual([["env:list", "--context", "production", "--scope", "functions", "--json", "--site", "site-1"]])
  })

  it("on a first deploy reads no host names: Cloudflare needs every required value locally, other hosts need a link", async () => {
    const root = await project("cloudflare", [apiKey], { linked: false })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const missing = await deploy([], root, hosts.env)

    expect(missing.exitCode).toBe(2)
    expect(missing.json.error?.code).toBe("SETUP_DEPLOY_ENV_MISSING")
    expect(missing.json.error?.why).toContain("This is the first deploy to cloudflare")
    expect(missing.json.error?.fix).toContain("vitehub link --host cloudflare")
    expect(await hosts.calls()).toEqual([])

    const withValue = await fakeHosts({ ...hostEnv.cloudflare, API_KEY: canary })
    const deployed = await deploy([], root, withValue.env)
    expect(deployed.exitCode, deployed.stderr).toBe(0)
    const calls = await withValue.calls()
    expect(calls.map(call => call.argv[0])).toEqual(["deploy"])
    expect(calls[0]!.secretsFile?.values).toEqual({ API_KEY: canary })
    expect(deployed.stderr).toContain("Setting API_KEY on cloudflare with the new version from the shell.")
    expectNoLeak(calls, deployed.stdout + deployed.stderr, [canary])

    const vercelRoot = await project("vercel", [apiKey], { linked: false, files: { ".env.production": `API_KEY=${canary}\n` } })
    const vercel = await fakeHosts(hostEnv.vercel)
    const unlinked = await deploy([], vercelRoot, vercel.env)
    expect(unlinked.exitCode).toBe(2)
    expect(unlinked.json.error?.code).toBe("SETUP_DEPLOY_ENV_NOT_LINKED")
    expect(unlinked.json.rerun).toBe("vitehub link --host vercel --create")
    expect(await vercel.calls()).toEqual([])
  })
})
