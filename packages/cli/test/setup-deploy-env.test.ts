import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, link, rm, stat, symlink, writeFile } from "node:fs/promises"
import { constants } from "node:os"
import { dirname, join } from "node:path"
import process from "node:process"
import { parseEnv } from "node:util"

import { describe, expect, it, onTestFinished } from "vitest"

import { readBuildOutput } from "../src/setup/build-output.ts"
import { checkDeployEnv } from "../src/setup/env.ts"
import { buildOutput, builtProject, cliProcess, expectNoLeak, fakeHosts } from "./setup-deploy-helpers.ts"
import { runSetup } from "./setup-helpers.ts"
import { createCliContext } from "./support/cli.ts"
import { cloudflareEnv, seedHostState, vercelEnv } from "./support/host.ts"
import { readLink, readText } from "./support/temp.ts"

import type { SetupDeployOutput, SetupError, SetupMissing } from "../src/setup/index.ts"

type DeployJson = SetupDeployOutput & { error?: SetupError, missing?: SetupMissing[], rerun?: string }
type Host = "cloudflare" | "vercel"

const canary = "canary-5e1d9b7c3a"
const previewCanary = "preview-canary-8b2f4d"
const tokens = [cloudflareEnv.CLOUDFLARE_API_TOKEN, vercelEnv.VERCEL_TOKEN]
const hostEnv: Record<Host, NodeJS.ProcessEnv> = { cloudflare: cloudflareEnv, vercel: vercelEnv }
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

function deploy(args: string[], root: string, env: NodeJS.ProcessEnv) {
  return runSetup<DeployJson>(["deploy", "--no-build", "--yes", ...args, "--json"], root, env)
}

describe("vitehub deploy checks Server Env", () => {
  const migratingDeploy = "npx wrangler d1 migrations apply DB --remote --config ./server/wrangler.json && npx wrangler deploy --config ./server/wrangler.json"

  it.each([
    { mode: "CLI credentials only", pushEnv: false, stageEnv: "", pushed: [] },
    {
      mode: "dedicated credentials from the stage file",
      pushEnv: true,
      stageEnv: `VITE_SANDBOX_TOKEN=${canary}\nVITE_SANDBOX_TEAM_ID=team_sandbox\nVITE_SANDBOX_PROJECT_ID=prj_sandbox\n`,
      pushed: ["VITE_SANDBOX_TOKEN", "VITE_SANDBOX_TEAM_ID", "VITE_SANDBOX_PROJECT_ID"],
    },
  ])("ignores legacy Vercel Sandbox aliases in existing build output: $mode", async ({ pushEnv, stageEnv, pushed }) => {
    const root = await project("vercel", [
      { names: ["VITE_SANDBOX_TOKEN", "VERCEL_TOKEN"], required: false, secret: true, hasDefault: false, owners: ["sandbox"] },
      { names: ["VITE_SANDBOX_TEAM_ID", "VERCEL_TEAM_ID"], required: false, secret: false, hasDefault: false, owners: ["sandbox"] },
      { names: ["VITE_SANDBOX_PROJECT_ID", "VERCEL_PROJECT_ID"], required: false, secret: false, hasDefault: false, owners: ["sandbox"] },
    ], { files: { ".env.production": stageEnv } })
    const build = await readBuildOutput(root, "vercel")
    const hosts = await fakeHosts({ ...hostEnv.vercel, VERCEL_PROJECT_ID: "prj_cli" })
    const written: string[] = []
    const output = await checkDeployEnv({
      context: createCliContext(root, { env: hosts.env }).context,
      entries: build.env,
      envDir: build.envDir,
      host: "vercel",
      interactive: false,
      link: { host: "vercel", ...links.vercel },
      outputDir: build.outputDir,
      preview: false,
      pushEnv,
      root,
      async run(_command, [namespace, action, name]) {
        if (namespace === "env" && action === "ls") return { exitCode: 0, stderr: "", stdout: '{"envs":[]}' }
        if (namespace === "env" && action === "add" && name) {
          written.push(name)
          return { exitCode: 0, stderr: "", stdout: "" }
        }
        throw new Error(`Unexpected command: ${namespace} ${action}`)
      },
      secrets: [],
      yes: true,
    })
    await output.apply()

    expect(written).toEqual(pushed)
    expect(output.output).toMatchObject({
      checked: ["VITE_SANDBOX_TOKEN", "VITE_SANDBOX_TEAM_ID", "VITE_SANDBOX_PROJECT_ID"],
      pushed,
    })
  })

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
    await seedHostState(hosts.env, { secrets: { API_KEY: "x" } })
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
      await seedHostState(hosts.env, { secrets: { UNDECLARED_TOKEN: canary } })
      const result = await deploy(["--preview"], root, hosts.env)
      expect(result.json.error?.code).toBe("SETUP_DEPLOY_ENV_STAGE_UNSAFE")
      expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"]])
    }
  })

  it("redeploys a linked Worker that was deleted on Cloudflare, and still fails on another secret list error", async () => {
    const root = await project("cloudflare", [apiKey])
    const hosts = await fakeHosts(hostEnv.cloudflare)
    await seedHostState(hosts.env, { missingWorker: true })
    const result = await deploy([], root, { ...hosts.env, API_KEY: canary })

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["secret", "list"], ["deploy", "--config"]])
    expect(result.json.env).toMatchObject({ missing: [], pushed: ["API_KEY"] })

    const failed = await deploy([], root, { ...hosts.env, API_KEY: canary, FAKE_HOST_FAIL: "wrangler secret list" })
    expect(failed.json.error).toMatchObject({ code: "SETUP_DEPLOY_FAILED", why: expect.stringContaining("wrangler secret list failed") })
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
    onTestFinished(async () => {
      for (const pid of [cli.pid, call?.pid]) {
        try {
          if (pid) process.kill(pid, "SIGKILL")
        }
        catch {}
      }
      if (call?.secretsFile) await rm(dirname(call.secretsFile.path), { force: true, recursive: true })
    })
    void cli.exited.then(result => { ended = result })
    for (let tries = 0; !call && !ended && tries < 100; tries++) {
      call = (await hosts.calls()).find(item => item.argv[0] === "deploy")
      if (!call) await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(call?.secretsFile, JSON.stringify(ended)).toMatchObject({ mode: 0o600, values: { API_KEY: canary } })
    process.kill(cli.pid, signal)
    const exited = await cli.exited

    expect(exited.code, exited.stderr).toBe(128 + constants.signals[signal])
    expect(existsSync(call!.secretsFile!.path)).toBe(false)
    expect(existsSync(dirname(call!.secretsFile!.path))).toBe(false)
    expect(() => process.kill(call!.pid, 0)).toThrow()
    expectNoLeak(await hosts.calls(), exited.stdout + exited.stderr, [canary])
  })

  it("uploads the preview stage of a Worker with OIDC bindings with `wrangler preview --secrets-file`", async () => {
    const claude = { binding: "CLAUDE", provider: "anthropic", organization_id: "org-1", federation_rule_id: "rule-1" }
    const wrangler = JSON.stringify({ name: "my-app", main: "index.mjs", federated_credentials: [claude], previews: { federated_credentials: [claude] } })
    const root = await project("cloudflare", [apiKey], { files: { ".output/server/wrangler.json": wrangler, ".env.production": `API_KEY=${canary}\n`, ".env.preview": `API_KEY=${previewCanary}\n` } })
    const hosts = await fakeHosts(hostEnv.cloudflare)
    const result = await deploy(["--preview", "--allow-shared", "federated_credentials:CLAUDE"], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    const call = (await hosts.calls())[1]!
    expect(call.argv.slice(0, 7)).toEqual(["preview", "--ignore-base-config", "--no-experimental-provision", "--config", "./server/wrangler.json", "--worker-name", "my-app"])
    const file = call.argv[call.argv.indexOf("--secrets-file") + 1]!
    expect(call.secretsFile).toEqual({ mode: 0o600, path: file, values: { API_KEY: previewCanary } })
    expect(existsSync(file)).toBe(false)
    expect(result.json).toMatchObject({ url: "https://d1-my-app.example.workers.dev", env: { pushed: ["API_KEY"], stage: "preview" } })
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [canary, previewCanary])
  })

  it("does not count a var outside `previews.vars` as set for `wrangler preview`", async () => {
    const claude = { binding: "CLAUDE" }
    const vars = { API_KEY: "plain" }
    for (const [previewVars, exitCode] of [[{}, 2], [{ vars }, 0]] as const) {
      const wrangler = JSON.stringify({ name: "my-app", main: "index.mjs", vars, federated_credentials: [claude], previews: { federated_credentials: [claude], ...previewVars } })
      const root = await project("cloudflare", [apiKey], { files: { ".output/server/wrangler.json": wrangler } })
      const hosts = await fakeHosts(hostEnv.cloudflare)
      const result = await deploy(["--preview", "--allow-shared", "federated_credentials:CLAUDE"], root, hosts.env)
      expect(result.exitCode, result.stderr).toBe(exitCode)
      if (exitCode) expect(result.json.error).toMatchObject({ code: "SETUP_DEPLOY_ENV_MISSING", why: expect.stringContaining("API_KEY") })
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
    await seedHostState(hosts.env, { vercel: { production: { API_KEY: "old" } } })
    const result = await deploy([], root, hosts.env)

    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 3))).toEqual([["env", "ls", "--environment"], ["env", "add", "SENTRY_DSN"], ["deploy", "--prebuilt", "--yes"]])
    expect(result.json.env.pushed).toEqual(["SENTRY_DSN"])

    const replaced = await fakeHosts(hostEnv.vercel)
    await seedHostState(replaced.env, { vercel: { production: { API_KEY: "old" } } })
    const pushed = await deploy(["--push-env"], root, replaced.env)

    expect(pushed.exitCode, pushed.stderr).toBe(0)
    const calls = await replaced.calls()
    const summary = calls.map(call => [...call.argv.slice(0, 3), call.stdin])
    expect(summary[0]).toEqual(["env", "ls", "--environment", ""])
    expect(summary.slice(1, -1).sort((a, b) => String(a[2]).localeCompare(String(b[2])))).toEqual([
      ["env", "add", "API_KEY", canary],
      ["env", "add", "SENTRY_DSN", "https://sentry.example"],
    ])
    expect(summary.at(-1)).toEqual(["deploy", "--prebuilt", "--yes", ""])
    expect(calls.find(call => call.argv[2] === "API_KEY")!.argv).toContain("--sensitive")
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
    expect(result.stderr).toContain("Generated VITEHUB_SECRET and saved it in .env.production.local. Setting it on cloudflare with the new version.")
    expectNoLeak(await hosts.calls(), result.stdout + result.stderr, [value])
    expect(JSON.stringify(result.json)).not.toContain(value)
    expect((await hosts.state()).secrets.VITEHUB_SECRET).toBe(value)
    const kept = join(root, ".env.production.local")
    expect(parseEnv(await readText(root, ".env.production.local"))).toEqual({ VITEHUB_SECRET: value })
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
    expect(await readText(root, "shared.env")).toBe(contents)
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
    expect(parseEnv(await readText(root, ".env.production.local"))).toEqual({ OTHER: "value", VITEHUB_SECRET: (await hosts.state()).secrets.VITEHUB_SECRET })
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
      expect(parseEnv(await readText(root, "config/nested/.env.production.local"))).toEqual({ VITEHUB_SECRET: (await hosts.state()).secrets.VITEHUB_SECRET })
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
    await seedHostState(hosts.env, { vercel: { production: { CFG_A: "on-host" } } })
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
    await seedHostState(alias.env, { vercel: { production: { GITHUB_TOKEN: "on-host" } } })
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
    await seedHostState(hosts.env, { vars: { FEATURE_FLAG: "on" } })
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
    await seedHostState(hosts.env, { netlify: { production: { API_KEY: "build-only" } }, netlifyScopes: { API_KEY: ["builds"] } })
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

    const netlifyRoot = await builtProject("netlify", {
      ".netlify/deployment.json": JSON.stringify({ env: [apiKey], host: "netlify", identity: { name: "my-app", source: "package" } }),
      ".gitignore": ".netlify\n.vitehub\n.env*\n",
      ".env.production": `API_KEY=${canary}\n`,
    })
    const netlify = await fakeHosts({ NETLIFY_AUTH_TOKEN: "netlify-token-1" })
    const unlinked = await deploy([], netlifyRoot, netlify.env)
    expect(unlinked.exitCode).toBe(2)
    expect(unlinked.json.error?.code).toBe("SETUP_DEPLOY_ENV_NOT_LINKED")
    expect(unlinked.json.rerun).toBe("vitehub link --host netlify --create")
    expect(await netlify.calls()).toEqual([])
  })

  const loginDeploy = (root: string, env: NodeJS.ProcessEnv, args: string[] = []) => runSetup<DeployJson>(["deploy", "--no-build", "--yes", "--json", ...args], root, env, { runHostCli: async () => ({ exitCode: 0, stdout: "ada\n" }) })

  it("stops on a lookup outage instead of assuming the Vercel project is missing", async () => {
    const root = await project("vercel", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n` }, linked: false })
    const hosts = await fakeHosts()
    await seedHostState(hosts.env, { vercelInspectError: "Error: Service unavailable (503)", vercel: { production: { API_KEY: "on-host" } } })
    const result = await loginDeploy(root, hosts.env)
    expect(result.exitCode).not.toBe(0)
    expect(result.json.error?.why).toContain("Service unavailable (503)")
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"]])
  })

  it("rechecks Vercel Env when project creation can reuse a concurrent project", async () => {
    const root = await project("vercel", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n` }, linked: false })
    const hosts = await fakeHosts()
    await seedHostState(hosts.env, { vercelOnCreate: { production: { API_KEY: "on-host" } } })
    const result = await loginDeploy(root, hosts.env)
    expect(result.exitCode, JSON.stringify(result.json)).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"], ["project", "add"], ["env", "ls"], ["deploy", "--prebuilt"]])
    expect(result.json.env?.pushed).toEqual([])
  })

  it("creates the Vercel project when the Vercel CLI answers an agent in JSON", async () => {
    const root = await project("vercel", [apiKey], { files: { ".env.production": `API_KEY=${canary}\n` }, linked: false })
    const hosts = await fakeHosts()
    await seedHostState(hosts.env, { vercelAgent: true })
    const result = await loginDeploy(root, hosts.env)
    expect(result.exitCode, JSON.stringify(result.json)).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"], ["project", "add"], ["env", "ls"], ["env", "add"], ["deploy", "--prebuilt"]])
  })

  it("uses the same Vercel project and scope as a matching folder link without an explicit team", async () => {
    const loginLink = { default: "vercel", schemaVersion: 2, targets: { vercel: { linkedAt: "", project: { name: "my-app" }, verified: false } } }
    const root = await project("vercel", [apiKey, sentry], { files: {
      ".env.production": `SENTRY_DSN=${canary}\n`,
      ".vercel/project.json": JSON.stringify({ orgId: "team_folder", projectId: "prj_folder", projectName: "my-app" }),
      ".vitehub/link.json": JSON.stringify(loginLink),
    }, linked: false })
    const hosts = await fakeHosts()
    await seedHostState(hosts.env, { vercel: { production: { API_KEY: "on-host" } } })
    const result = await loginDeploy(root, hosts.env)
    expect(result.exitCode, JSON.stringify(result.json)).toBe(0)
    const argv = (await hosts.calls()).map(call => call.argv)
    expect(argv.map(args => args.slice(0, 2))).toEqual([["env", "ls"], ["env", "add"], ["deploy", "--prebuilt"]])
    for (const args of argv) expect(args.slice(args.indexOf("--project"), args.indexOf("--scope") + 2)).toEqual(["--project", "prj_folder", "--scope", "team_folder"])
  })

  it("requires a production deploy first for a missing Vercel preview project", async () => {
    const root = await project("vercel", [apiKey], { files: { ".env.preview": `API_KEY=${canary}\n` }, linked: false })
    const hosts = await fakeHosts()
    const result = await loginDeploy(root, hosts.env, ["--preview"])
    expect(result.exitCode).not.toBe(0)
    expect(result.json.error?.fix).toContain("Remove --preview")
    expect((await hosts.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"]])
  })

  it("explicitly targets Preview on an existing Vercel project", async () => {
    const root = await project("vercel", [apiKey])
    const hosts = await fakeHosts(hostEnv.vercel)
    await seedHostState(hosts.env, { vercel: { preview: { API_KEY: "on-host" } } })
    const result = await deploy(["--preview"], root, hosts.env)
    expect(result.exitCode, result.stderr).toBe(0)
    expect((await hosts.calls()).map(call => call.argv)).toEqual([
      ["env", "ls", "--environment", "preview", "--json", "--project", "prj_1", "--scope", "team_1"],
      ["deploy", "--prebuilt", "--yes", "--json", "--environment", "preview", "--project", "prj_1", "--scope", "team_1"],
    ])
  })

  it("on a first Vercel deploy, creates the project, sets the local values on it, then deploys and links it", async () => {
    const files = { ".env.production": `API_KEY=${canary}\n` }
    const login = { VERCEL_TEAM_ID: "team_1" }
    const root = await project("vercel", [apiKey], { files, linked: false })
    const hosts = await fakeHosts(login)
    const deployed = await loginDeploy(root, hosts.env)

    expect(deployed.exitCode, JSON.stringify(deployed.json)).toBe(0)
    expect((await hosts.calls()).map(call => call.argv.slice(0, 3))).toEqual([
      ["project", "inspect", "my-app"],
      ["project", "add", "my-app"],
      ["env", "ls", "--environment"],
      ["env", "add", "API_KEY"],
      ["deploy", "--prebuilt", "--yes"],
    ])
    expect((await hosts.calls()).slice(0, 4).map(call => call.argv.slice(3))).toEqual([
      ["--scope", "team_1"],
      ["--scope", "team_1"],
      ["production", "--json", "--project", "my-app", "--scope", "team_1"],
      ["--environment", "production", "--sensitive", "--yes", "--project", "my-app", "--scope", "team_1"],
    ])
    expect(deployed.stderr).toContain("Creating the my-app project on vercel, so deploy can set its variables.")
    expect((await readLink(root)).targets.vercel?.project.name).toBe("my-app")
    expectNoLeak(await hosts.calls(), deployed.stdout + deployed.stderr, [canary])

    const existingRoot = await project("vercel", [apiKey], { files, linked: false })
    const existing = await fakeHosts(login)
    await seedHostState(existing.env, { vercel: { production: { API_KEY: "on-host" } }, vercelProjects: ["my-app"] })
    const reused = await loginDeploy(existingRoot, existing.env)
    expect(reused.exitCode, JSON.stringify(reused.json)).toBe(0)
    expect((await existing.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"], ["env", "ls"], ["deploy", "--prebuilt"]])

    const loginLink = { default: "vercel", schemaVersion: 2, targets: { vercel: { account: { id: "team_1" }, linkedAt: "", project: { name: "my-app" }, verified: false } } }
    const loginLinkedRoot = await project("vercel", [apiKey], { files: { ...files, ".vitehub/link.json": JSON.stringify(loginLink) }, linked: false })
    const loginLinked = await fakeHosts(login)
    const fromLink = await loginDeploy(loginLinkedRoot, loginLinked.env)
    expect(fromLink.exitCode, JSON.stringify(fromLink.json)).toBe(0)
    expect((await loginLinked.calls()).map(call => call.argv.slice(0, 2))).toEqual([["project", "inspect"], ["project", "add"], ["env", "ls"], ["env", "add"], ["deploy", "--prebuilt"]])
  })
})
