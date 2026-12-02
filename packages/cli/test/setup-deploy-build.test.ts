import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { delimiter, join, resolve } from "node:path"
import process from "node:process"

import { expect, it } from "vitest"

import { expectNoLeak, fakeHosts } from "./setup-deploy-helpers.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { SetupDeployOutput } from "../src/setup/index.ts"

const repoRoot = resolve(import.meta.dirname, "../../..")

const realSpawn: ViteHubCliSpawn = (command, args, options = {}) => new Promise((resolveResult, reject) => {
  const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] })
  child.stdout.on("data", chunk => process.stderr.write(chunk))
  child.stderr.on("data", chunk => process.stderr.write(chunk))
  child.on("error", reject)
  child.on("close", (exitCode, signal) => resolveResult({ exitCode, signal }))
})

async function linkWorkspaceInstall(app: string): Promise<void> {
  const root = join(repoRoot, "node_modules")
  const local = join(app, "node_modules")
  await mkdir(join(local, ".bin"), { recursive: true })
  for (const entry of await readdir(root)) {
    if (entry !== ".bin") await symlink(join(root, entry), join(local, entry))
  }
  for (const bin of await readdir(join(root, ".bin"))) {
    if (bin !== "wrangler" && !bin.startsWith("wrangler.")) await symlink(join(root, ".bin", bin), join(local, ".bin", bin))
  }
}

it("builds a `vitehub init` Cloudflare app for real and uploads it with a fake Wrangler", async () => {
  const parent = await createProject()
  const init = await runSetup(["init", "app", "--host", "cloudflare", "--features", "kv", "--pm", "pnpm", "--no-install", "--yes", "--json"], parent)
  expect(init.exitCode, init.stdout + init.stderr).toBe(0)
  const app = join(parent, "app")
  await linkWorkspaceInstall(app)
  expect(existsSync(join(app, "node_modules/.bin/wrangler"))).toBe(false)
  const manifest = JSON.parse(await readFile(join(app, "package.json"), "utf8")) as { scripts: Record<string, string> }
  expect(manifest.scripts.build).toBe("vite build")
  manifest.scripts.build = "vp build"
  await writeFile(join(app, "package.json"), JSON.stringify(manifest, null, 2))

  const hosts = await fakeHosts({ CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_API_TOKEN: "cf-token-1" })
  const { CI: _ci, CLOUDFLARE_API_TOKEN: _token, VITEHUB_TRUST_PROXY: _trustProxy, ...machine } = process.env
  const env: NodeJS.ProcessEnv = { ...machine, ...hosts.env, PATH: [hosts.env.PATH, process.env.PATH].join(delimiter) }
  const result = await runSetup<SetupDeployOutput>(["deploy", "--yes", "--json"], app, env, { spawn: realSpawn })

  expect(result.exitCode, result.stdout + result.stderr).toBe(0)
  const output = join(app, ".output")
  const nitro = JSON.parse(await readFile(join(output, "nitro.json"), "utf8")) as { commands: { deploy: string } }
  expect(nitro.commands.deploy).toBe("npx wrangler deploy --config ./server/wrangler.json")
  const wrangler = JSON.parse(await readFile(join(output, "server/wrangler.json"), "utf8")) as { name: string, main: string }
  expect(existsSync(join(output, "server", wrangler.main))).toBe(true)

  const calls = await hosts.calls()
  expect(calls.map(call => [call.argv, call.stdin, call.cwd])).toEqual([
    [["deploy", "--config", "./server/wrangler.json", "--keep-vars"], "", output],
  ])
  const url = `https://${wrangler.name}.example.workers.dev`
  expect(result.json).toEqual({
    env: {
      checked: ["VITEHUB_TRUST_PROXY", "VITEHUB_SECRET"],
      missing: [
        { names: ["VITEHUB_TRUST_PROXY"], path: "env.server.vitehub.trustProxy", secret: false },
        { names: ["VITEHUB_SECRET"], owners: ["env"], secret: true },
      ],
      pushed: [],
      stage: "production",
    },
    host: "cloudflare",
    schemaVersion: 1,
    url,
    version: "version-1",
  })
  expect(result.stderr).toContain("Warning: optional env not set on cloudflare: VITEHUB_TRUST_PROXY (env.server.vitehub.trustProxy), VITEHUB_SECRET (env).")
  expectNoLeak(calls, result.stdout + result.stderr, ["cf-token-1"])
}, 600_000)

it.each([
  { appName: "shop", workerName: "shop--live", explicitWorker: true },
  { appName: "a".repeat(64), workerName: "a".repeat(48), explicitWorker: false },
])("keeps Cloudflare resources after the first deploy links $workerName", async ({ appName, workerName, explicitWorker }) => {
  const app = await createProject({
    "package.json": JSON.stringify({ name: "app", scripts: { build: "vp build" }, type: "module" }),
    "frontend/package.json": JSON.stringify({ name: appName }),
    "frontend/server/api/health.get.ts": "export default () => 'ok'\n",
  })
  await linkWorkspaceInstall(app)
  const config = join(app, "vite.config.ts")
  const writeConfig = (name: string) => writeFile(config, `import { vitehub } from "vite-hub"
export default {
  root: "frontend",
  plugins: [vitehub({ host: "cloudflare", name: ${JSON.stringify(name)}, blob: true, env: false })],
  nitro: { output: { dir: ${JSON.stringify(join(app, ".output"))} }, cloudflare: { wrangler: ${JSON.stringify(explicitWorker ? { name: workerName } : {})} } },
}
`)
  await writeConfig(appName)

  const hosts = await fakeHosts({ CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_API_TOKEN: "cf-token-1" })
  const { CI: _ci, ...machine } = process.env
  const env = { ...machine, ...hosts.env, npm_config_user_agent: "npm", PATH: [hosts.env.PATH, process.env.PATH].join(delimiter) }
  const buildWithoutEnv: ViteHubCliSpawn = async (command, args, options) => {
    const result = await realSpawn(command, args, options)
    if (result.exitCode === 0) {
      const file = join(app, ".output/deployment.json")
      const output = JSON.parse(await readFile(file, "utf8")) as { env?: unknown }
      await writeFile(file, JSON.stringify({ ...output, env: [] }))
    }
    return result
  }
  const deploy = () => runSetup<SetupDeployOutput>(["deploy", "--yes", "--json", "--no-provision"], app, env, { spawn: buildWithoutEnv })
  const wrangler = async (): Promise<unknown> => JSON.parse(await readFile(join(app, ".output/server/wrangler.json"), "utf8"))
  const first = await deploy()
  expect(first.exitCode, first.stdout + first.stderr).toBe(0)
  const resources = { name: workerName, r2_buckets: [{ binding: "BLOB", bucket_name: appName.slice(0, 48) }] }
  const before = await wrangler()
  expect(before).toMatchObject(resources)
  expect(JSON.parse(await readFile(join(app, ".vitehub/link.json"), "utf8"))).toMatchObject({ targets: { cloudflare: { project: { name: workerName }, resourceScope: appName } } })

  const second = await deploy()
  expect(second.exitCode, second.stdout + second.stderr).toBe(0)
  expect(await wrangler()).toMatchObject(resources)

  await writeConfig("shop-renamed")
  const renamed = await deploy()
  expect(renamed.exitCode, renamed.stdout + renamed.stderr).toBe(0)
  expect(await wrangler()).toMatchObject(resources)
  expect((await hosts.calls()).slice(1).map(call => [call.argv, call.cwd])).toEqual([
    [["deploy", "--config", "./server/wrangler.json", "--name", workerName, "--keep-vars"], join(app, ".output")],
    [["deploy", "--config", "./server/wrangler.json", "--name", workerName, "--keep-vars"], join(app, ".output")],
  ])
}, 600_000)
