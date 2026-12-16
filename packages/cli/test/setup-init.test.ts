import { execFile, execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { locateViteHubConfig } from "@vite-hub/internal/config-edit"
import { featureIds, featureSupport } from "@vite-hub/internal/features"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

import { initPackages, nuxiPackage, nuxtNitroPackage } from "../src/setup/init.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { SetupError, SetupInitPlan, SetupMissing, SetupStatus } from "../src/setup/index.ts"

const repository = fileURLToPath(new URL("../../../", import.meta.url))
const installation = join(repository, "fixtures/docs-hosts/installation")
const hosts = ["cloudflare", "vercel", "netlify", "deno", "node"] as const

type InitResult = SetupInitPlan & { error?: SetupError, missing?: SetupMissing[], rerun?: string }
type StatusResult = SetupStatus & { stack: SetupInitPlan["stack"] | null }

function init(args: string[], cwd: string, spawn?: ViteHubCliSpawn) {
  return runSetup<InitResult>(["init", ...args, "--json"], cwd, {}, spawn ? { spawn } : {})
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.map(async file => [relative(root, file), await readFile(file, "utf8")] as const)))
}

function nativeFeatures(host: typeof hosts[number]): string[] {
  return ["kv", "queue", "blob", "cache"].filter(id => featureSupport(id as "kv", host).level === "native").slice(0, 3)
}

describe("vitehub init", () => {
  it.each(hosts)("creates the installation app for %s", async (host) => {
    const parent = await createProject()
    const features = nativeFeatures(host)
    const result = await init(["my-app", "--host", host, "--features", features.join(","), "--no-install", "--yes"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.loadConfig).not.toHaveBeenCalled()
    const root = join(parent, "my-app")
    expect(result.json).toMatchObject({ features, framework: "vite", host, mode: "create", root, status: "applied" })

    const files = await snapshot(root)
    expect(Object.keys(files).sort()).toEqual([".gitignore", "package.json", ...(host === "cloudflare" ? ["pnpm-workspace.yaml"] : []), "server/api/health.get.ts", "tsconfig.json", "vite.config.ts"])
    if (host === "cloudflare") expect(files["pnpm-workspace.yaml"]).toBe("allowBuilds:\n  esbuild: false\n  workerd: false\n")
    expect(JSON.parse(files["package.json"]!)).toEqual({ ...JSON.parse(await readFile(join(installation, "package.fixture.json"), "utf8")), name: "my-app" })
    expect(files["tsconfig.json"]).toBe(await readFile(join(installation, "tsconfig.json"), "utf8"))
    expect(files["server/api/health.get.ts"]).toBe('import { defineEventHandler } from "vite-hub/server"\n\nexport default defineEventHandler(() => ({ ok: true }))\n')
    expect(files[".gitignore"]).toBe(`node_modules\n.output\n.vitehub\n${{ cloudflare: ".wrangler\n", netlify: ".netlify\n", vercel: ".vercel\n" }[host as string] ?? ""}.env*\n!.env.example\n`)

    const fixture = (await readFile(join(installation, "vite.config.ts"), "utf8")).replace("vitehub()", "VITEHUB")
    const config = files["vite.config.ts"]!
    expect(config.replace(/vitehub\(\{.*\}\)/u, "VITEHUB")).toBe(fixture)
    expect(locateViteHubConfig("vite.config.ts", config)).toMatchObject({
      ok: true,
      site: { keys: { host: { value: host }, ...Object.fromEntries(features.map(id => [id, { value: true }])) } },
    })
    expect(result.json.install.packages).toEqual(expect.arrayContaining([...initPackages.vite.prod]))
    expect(result.json.install.devPackages).toEqual([...initPackages.vite.dev])
    expect(result.json.nextSteps).toContain(`Install the packages: ${result.json.install.command}`)

    const status = await runSetup<StatusResult>(["status", "--json"], root)
    expect(status.json.host).toEqual({ name: host, source: "config" })
    for (const id of features) expect(status.json.features.find(item => item.id === id)?.enabled).toBe("on")
    expect(status.json.stack).toEqual({ command: `pnpm dlx vite-hub init my-app --host ${host} --features ${[...features].sort().join(",")} --framework vite --pm ${host === "cloudflare" ? "pnpm" : "npm"} --yes`, omits: [] })
    expect(result.json.stack).toEqual(status.json.stack)
  })

  it.each(["vite", "nuxt"])("writes the Content starter for %s and no content key", async (framework) => {
    const parent = await createProject()
    const root = join(parent, "my-app")
    const scaffoldNuxt: ViteHubCliSpawn = async (_command, args) => {
      expect(args).toContain("init")
      await mkdir(root)
      await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { nuxt: "^5.0.0" }, type: "module" }))
      await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n")
      return { exitCode: 0 }
    }
    const result = await init(["my-app", "--framework", framework, "--host", "node", "--features", "content", "--no-install", "--yes"], parent, framework === "nuxt" ? scaffoldNuxt : undefined)
    expect(result.exitCode, result.stdout).toBe(0)
    const files = await snapshot(root)
    expect(files["server/content.ts"]).toContain("defineContent({")
    expect(files["server/content.ts"]).not.toContain("extends")
    expect(files["server/content.ts"]).not.toContain("vite-hub/cms")
    expect(files[`${framework}.config.ts`]).not.toMatch(/\bcontent\b/u)
    expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/content", "@vite-hub/cms", "zod", "@vite-hub/database", "@vite-hub/workspace", "@vite-hub/blob"]))
    const status = await runSetup<StatusResult>(["status", "--json"], root)
    expect(status.json.features.find(item => item.id === "content")?.enabled).toBe("on")
  })

  it("ignores every .env file of a new app except .env.example", async () => {
    const parent = await createProject()
    const result = await init(["my-app", "--host", "node", "--features", "kv", "--no-install", "--yes"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    const root = join(parent, "my-app")
    execFileSync("git", ["init", "--quiet"], { cwd: root, env: { ...process.env, LC_ALL: "C" } })
    const files = [".env", ".env.local", ".env.production", ".env.staging.local", ".env.example"]
    const ignored = execFileSync("git", ["check-ignore", ...files], { cwd: root, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } })
    expect(ignored.trim().split("\n")).toEqual([".env", ".env.local", ".env.production", ".env.staging.local"])
  })

  it("is a no-op when the same command runs again", async () => {
    const parent = await createProject()
    const args = ["my-app", "--host", "vercel", "--features", "kv,queue", "--option", "kv.driver=upstash", "--no-install", "--yes"]
    expect((await init(args, parent)).exitCode).toBe(0)
    const before = await snapshot(join(parent, "my-app"))

    const again = await init(args, parent)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], mode: "adopt", status: "unchanged" })
    expect(await snapshot(join(parent, "my-app"))).toEqual(before)
  })

  it("reports the same stack as status without writing a README", async () => {
    const parent = await createProject()
    const result = await init(["shop", "--host", "vercel", "--features", "kv", "--option", "kv.driver=upstash", "--no-install", "--yes"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    const command = "pnpm dlx vite-hub init shop --host vercel --features kv --option kv.driver=upstash --framework vite --pm npm --yes"
    expect(result.json.stack).toEqual({ command, omits: [] })
    expect(existsSync(join(parent, "shop/README.md"))).toBe(false)
    const status = await runSetup<StatusResult>(["status", "--json"], join(parent, "shop"))
    expect(status.json.stack).toEqual({ command, omits: [] })
  })

  it("refuses an unknown flag before any write", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", "--features", "", "--nope", "--yes"], parent)
    expect(result.exitCode).not.toBe(0)
    expect(result.json.error).toMatchObject({ code: "CLI_R0003", message: expect.stringContaining('Unknown argument "--nope"') })
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it.each(["--yes=false", "--yes=", "--dry-run=false", "--no-install=true", "--nuxt-nightly=false", "--help=false", "--json=false", "-y=false", "-h=false"])("rejects %s before confirmation or writes", async (flag) => {
    const parent = await createProject()
    const result = await init(["app", "--host=node", "--features=kv", "--no-install", flag], parent)
    expect(result.exitCode).toBe(1)
    expect(result.json).toMatchObject({ schemaVersion: 1, error: { code: "CLI_R0003", message: expect.stringContaining(flag) } })
    expect(await readdir(parent)).toEqual([])
  })

  it.each(["kv,--yes", "kv,--yes=false", "-kv", "unknown-feature"])("rejects invalid feature list %s even when another list follows", async (features) => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", `--features=${features}`, "--features", "kv", "--yes", "--no-install"], parent)
    expect(result.exitCode).toBe(1)
    expect(result.json.error?.code).toBe("CLI_R0003")
    expect(await readdir(parent)).toEqual([])
  })

  it("accepts inline option values and a bare confirmation", async () => {
    const parent = await createProject()
    const args = ["my app", "--host=vercel", "--features=kv,kv", "--option=kv.driver=upstash", "--pm=pnpm", "--no-install", "-y"]
    const plan = await init([...args, "--dry-run"], parent)
    expect(plan.json).toMatchObject({ features: ["kv"], packageManager: "pnpm", status: "planned" })
    expect(await readdir(parent)).toEqual([])
    const applied = await init(args, parent)
    expect(applied.json.status).toBe("applied")
    expect(await readFile(join(parent, "my app", "vite.config.ts"), "utf8")).toContain("upstash")
  })

  it.each([
    { args: ["--host", "node", "--features", "kv"], flags: "--host node --features kv" },
    { args: ["--template", "agent"], flags: "--template agent" },
  ])("keeps the explicit manager in the $flags confirmation command", async ({ args, flags }) => {
    const parent = await createProject({ "package-lock.json": "{}" })
    const result = await init(["my app", ...args, "--pm", "pnpm", "--no-install"], parent)
    expect(result.exitCode).toBe(2)
    expect(result.json).toMatchObject({ packageManager: "pnpm", rerun: `pnpm dlx vite-hub init 'my app' ${flags} --pm pnpm --no-install --yes --json` })
    const detected = await init(["my app", ...args], parent)
    expect(detected.json).toMatchObject({ packageManager: "npm", rerun: `pnpm dlx vite-hub init 'my app' ${flags} --pm npm --yes --json` })
    expect(await readdir(parent)).toEqual(["package-lock.json"])
  })

  it("keeps an explicit pnpm when the host is missing", async () => {
    const result = await init(["app", "--features", "kv", "--pm=pnpm"], await createProject())
    expect(result.exitCode).toBe(2)
    expect(result.json.rerun).toBe("pnpm dlx vite-hub init app --host '<host>' --features kv --pm pnpm --yes --json")
  })

  it("names the flag and its choices without a terminal", async () => {
    const parent = await createProject()
    const json = await init(["app", "--features", "kv", "--yes"], parent)
    expect(json.exitCode).toBe(2)
    expect(json.json.error).toMatchObject({ code: "SETUP_INPUT_NEEDED", message: "Pass --host (cloudflare, vercel, netlify, deno, node) when running without an interactive terminal." })
    expect(json.json.missing).toEqual([{ choices: [...hosts], field: "host" }])
    expect(json.json.rerun).toBe("pnpm dlx vite-hub init app --host '<host>' --features kv --yes --json")

    const text = await runSetup(["init", "app", "--features", "kv", "--yes"], parent)
    expect(text.exitCode).toBe(2)
    expect(text.stderr).toContain("Pass --host (cloudflare, vercel, netlify, deno, node) when running without an interactive terminal.")
    expect(existsSync(join(parent, "app"))).toBe(false)

    const none = await init([], parent)
    expect(none.json.missing?.map(item => item.field)).toEqual(["dir", "host", "features"])
  })

  it("keeps the nightly choice when asking for a missing host", async () => {
    const result = await init(["site", "--nuxt-nightly", "--features", "kv"], await createProject())
    expect(result.exitCode).toBe(2)
    expect(result.json.rerun).toContain("--framework nuxt --nuxt-nightly")
  })

  it("prints the plan and exits 2 without --yes and without a terminal", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", "--features", "kv"], parent)
    expect(result.exitCode).toBe(2)
    expect(result.json).toMatchObject({ error: { code: "CLI_R0004" }, rerun: "pnpm dlx vite-hub init app --host node --features kv --yes --json", status: "planned" })
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("fails an unsupported host pair before any write", async () => {
    const [host, id] = hosts.flatMap(name => featureIds.filter(item => featureSupport(item, name).level === "unsupported").map(item => [name, item] as const))[0]!
    const parent = await createProject()
    const result = await init(["app", "--host", host, "--features", `kv,${id}`, "--no-install", "--yes"], parent)
    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED" })
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("fails the SMTP Email driver on Cloudflare before any write", async () => {
    const parent = await createProject()
    for (const mode of ["--dry-run", "--yes"]) {
      const result = await init(["app", "--host", "cloudflare", "--features", "email", "--option", "email.driver=smtp", "--no-install", mode], parent)
      expect(result.exitCode, mode).toBe(3)
      expect(result.json.error).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED" })
    }
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("plans the Drizzle release that ViteHub supports for a Database app", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", "--features", "database", "--no-install", "--yes"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/database", "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"]))
    expect(result.json.install.devPackages).toEqual(expect.arrayContaining(["drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"]))
    expect(result.json.install.command).toContain('"drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"')
    expect(result.json.install.command).toContain('"drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"')
  })

  it("plans nodemailer for the SMTP Email driver on Node", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", "--features", "email", "--option", "email.driver=smtp", "--no-install", "--yes"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages).toEqual(expect.arrayContaining(["@vite-hub/email", "nodemailer"]))
    expect(await readFile(join(parent, "app", "vite.config.ts"), "utf8")).toContain("email: { driver: \"smtp\" }")
  })

  it("asks for a provider option with an init rerun", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "vercel", "--features", "email", "--no-install", "--yes"], parent)
    expect(result.exitCode).toBe(2)
    expect(result.json.missing).toEqual([{ choices: ["resend", "log"], field: "email.driver" }])
    expect(result.json.rerun).toBe("pnpm dlx vite-hub init app --host vercel --features email --option email.driver=resend --no-install --yes --json")
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it.each([
    ["vercel", undefined, "node_modules\n.output\n.vitehub\n.vercel\n.env*\n!.env.example\n"],
    ["vercel", ".output\n/.vercel/\n", ".output\n/.vercel/\nnode_modules\n.vitehub\n.env*\n!.env.example\n"],
    ["cloudflare", ".vitehub\n", ".vitehub\nnode_modules\n.output\n.wrangler\n.env*\n!.env.example\n"],
  ] as const)("ignores the %s CLI folder when it adopts an app with .gitignore %j", async (host, gitignore, expected) => {
    const root = await createProject({
      ...(gitignore === undefined ? {} : { ".gitignore": gitignore }),
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, name: "shop", packageManager: "pnpm@10.0.0", type: "module" }),
      "vite.config.ts": "import { defineConfig } from 'vite'\n\nexport default defineConfig({})\n",
    })
    const result = await init([".", "--host", host, "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(expected)
  })

  it.each([
    ["node", "node_modules\ndist\n*.local\n", "node_modules\ndist\n*.local\n.output\n.vitehub\n.env*\n!.env.example\n"],
    ["cloudflare", "node_modules\n.output\n.data\n.nuxt\n.env\n.env.*\n!.env.example\n", "node_modules\n.output\n.data\n.nuxt\n.env\n.env.*\n!.env.example\n.vitehub\n.wrangler\n"],
  ] as const)("ignores the build output and .env files when it adopts a %s app with .gitignore %j", async (host, gitignore, expected) => {
    const root = await createProject({
      ".gitignore": gitignore,
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, name: "shop", packageManager: "pnpm@10.0.0", type: "module" }),
      "vite.config.ts": "import { defineConfig } from 'vite'\n\nexport default defineConfig({})\n",
    })
    const result = await init([".", "--host", host, "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(expected)
  })

  it.each([
    ".env\n.env.local\n.{wrangler,vercel}\n",
    ".env/\n.env.*/\n.wrangler\n!/.wrangler/\n",
    ".env*\n.wrangler\n",
    ".env*\n!/.env.example\n*.example\n.wrangler\n",
  ])("repairs incomplete or overridden Git ignore rules: %j", async (gitignore) => {
    const root = await createProject({
      ".gitignore": gitignore,
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, name: "shop", type: "module" }),
      "vite.config.ts": "import { defineConfig } from 'vite'\nexport default defineConfig({})\n",
      ".env.local": "",
      ".env.production": "",
      ".env.example": "",
      ".wrangler/state": "",
    })
    const git = promisify(execFile)
    await git("git", ["init", "-q"], { cwd: root })
    const result = await init([".", "--host", "cloudflare", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    const ignored = await git("git", ["-c", "core.excludesFile=", "check-ignore", "--no-index", "--", ".env.local", ".env.production", ".env.example", ".wrangler/state"], { cwd: root })
    expect(ignored.stdout.trim().split(/\r?\n/u)).toEqual([".env.local", ".env.production", ".wrangler/state"])
    const updated = await readFile(join(root, ".gitignore"), "utf8")
    expect(updated.startsWith(gitignore)).toBe(true)
    const repeated = await init([".", "--host", "cloudflare", "--features", "kv", "--no-install", "--yes"], root)
    expect(repeated.exitCode, repeated.stdout).toBe(0)
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(updated)
  })

  it("creates starters in their discovery directories when adopting an app with a Vite root", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, type: "module" }),
      "vite.config.ts": 'export default { root: "src" }',
    })
    const result = await init([".", "--host", "node", "--features", "source", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(existsSync(join(root, "server/sources/docs.ts"))).toBe(true)
    expect(existsSync(join(root, "src/server/sources"))).toBe(false)
  })

  it("adopts an existing Vite app without overwriting a file", async () => {
    const root = await createProject({
      ".gitignore": "node_modules\n",
      "README.md": "# Shop\n\nMy app.\n\n<!-- vitehub:stack -->\nold stack\n<!-- /vitehub:stack -->\n",
      "index.html": "<div id=app></div>\n",
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, name: "shop", packageManager: "pnpm@10.0.0", type: "module" }),
      "vite.config.ts": "import { defineConfig } from 'vite'\n\nexport default defineConfig({\n  server: { port: 4000 },\n})\n",
    })
    const result = await init([".", "--host", "cloudflare", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json).toMatchObject({ mode: "adopt", status: "applied" })
    expect(result.json.changes.map(change => [change.path, change.kind])).toEqual([["pnpm-workspace.yaml", "create"], [".gitignore", "patch"], ["vite.config.ts", "patch"]])
    expect(await readFile(join(root, "vite.config.ts"), "utf8")).toBe("import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  server: { port: 4000 },\n  plugins: [vitehub({ host: 'cloudflare', kv: true })],\n})\n")
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe("node_modules\n.output\n.vitehub\n.wrangler\n.env*\n!.env.example\n")
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("# Shop\n\nMy app.\n\n<!-- vitehub:stack -->\nold stack\n<!-- /vitehub:stack -->\n")
    expect(await readFile(join(root, "index.html"), "utf8")).toBe("<div id=app></div>\n")
    expect(result.json.install.devPackages).toEqual(["typescript@^6", "@types/node@^24"])
  })

  it("leaves an app untouched when a root spread can override its plugins", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" }, type: "module" }),
      "vite.config.ts": "export default { plugins: [], ...shared }\n",
    })
    const before = await snapshot(root)
    const result = await init([".", "--host", "node", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_CONFIG_MANUAL" })
    expect(await snapshot(root)).toEqual(before)
  })

  it.each(["vite", "nuxt"] as const)("adopts a %s app with a namespace registration without adding another plugin", async (framework) => {
    const config = framework === "nuxt"
      ? 'import * as hub from "vite-hub/nuxt"\nexport default { modules: [[hub.default, { host: "node" }]] }\n'
      : 'import * as hub from "vite-hub"\nexport default { plugins: [hub.vitehub({ host: "node" })] }\n'
    const file = `${framework}.config.ts`
    const root = await createProject({
      "package.json": JSON.stringify({ devDependencies: { [framework]: framework === "nuxt" ? "^5.0.0" : "*" }, type: "module" }),
      [file]: config,
    })
    const args = [".", "--host", "cloudflare", "--features", "kv", "--no-install", "--yes"]
    const result = await init(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    const after = await readFile(join(root, file), "utf8")
    expect(after).toBe(config.replace('host: "node"', 'host: "cloudflare", kv: true'))
    const again = await init(args, root)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })
  })

  it.each(["vite", "nuxt"] as const)("leaves host migration of an existing %s stack manual", async (framework) => {
    for (const options of ["browser: true", 'cache: { driver: "cloudflare" }', "browser: browserOptions"]) {
      const config = framework === "nuxt"
        ? `export default { modules: [["vite-hub/nuxt", { host: "cloudflare", ${options} }]] }\n`
        : `import { vitehub } from "vite-hub"\nexport default { plugins: [vitehub({ host: "cloudflare", ${options} })] }\n`
      const root = await createProject({ "package.json": JSON.stringify({ dependencies: { [framework]: framework === "nuxt" ? "^5.0.0" : "*" } }), [`${framework}.config.ts`]: config })
      const before = await snapshot(root)
      const calls: string[] = []
      const result = await init([".", "--host", "node", "--features", "kv", "--yes"], root, async (command) => {
        calls.push(command)
        return { exitCode: 0 }
      })
      expect(result.exitCode, result.stdout).toBe(3)
      expect(result.json.error?.code).toBe("SETUP_INIT_HOST_MIGRATION")
      expect(calls).toEqual([])
      expect(await snapshot(root)).toEqual(before)
    }
  })

  it.each([["vite", false], ["nuxt", false], ["nuxt", true]] as const)("adopts a config-less %s app without replacing existing files (unrelated Vite config: %s)", async (framework, unrelatedViteConfig) => {
    const root = await createProject({
      "package.json": JSON.stringify({ devDependencies: { [framework]: framework === "nuxt" ? "^5.0.0" : "*" }, type: "module" }),
      "index.html": "<div id=app></div>\n",
      ...(unrelatedViteConfig ? { "vite.config.ts": "export default { plugins: [] }\n" } : {}),
    })
    const before = await snapshot(root)
    const args = [".", "--host", "cloudflare", "--features", "kv", "--no-install", "--yes"]
    const file = `${framework}.config.ts`

    const dryRun = await init([...args, "--dry-run"], root)
    expect(dryRun.exitCode, dryRun.stdout).toBe(0)
    expect(dryRun.json.changes).toContainEqual(expect.objectContaining({ kind: "create", path: file }))
    expect(await snapshot(root)).toEqual(before)

    const result = await init(args, root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json).toMatchObject({ framework, mode: "adopt", status: "applied" })
    expect(locateViteHubConfig(file, await readFile(join(root, file), "utf8"))).toMatchObject({
      ok: true,
      site: { keys: { kv: { value: true }, host: { value: "cloudflare" } } },
    })
    const after = await snapshot(root)
    expect(after).toMatchObject(before)
    const again = await init(args, root)
    expect(again.exitCode, again.stdout).toBe(0)
    expect(again.json).toMatchObject({ changes: [], status: "unchanged" })
    expect(await snapshot(root)).toEqual(after)
  })

  it.each(["vite", "nuxt"] as const)("does not create a config for a config-less %s app when feature planning fails", async (framework) => {
    const root = await createProject({ "package.json": JSON.stringify({ dependencies: { [framework]: framework === "nuxt" ? "^5.0.0" : "*" } }) })
    const before = await snapshot(root)
    const result = await init([".", "--host", "netlify", "--features", "browser", "--no-install", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_FEATURE_UNSUPPORTED")
    expect(await snapshot(root)).toEqual(before)
  })

  it("leaves a config-less Nuxt app with local layers manual", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { nuxt: "^5.0.0" } }),
      "layers/base/nuxt.config.ts": 'export default { modules: ["vite-hub/nuxt"] }\n',
    })
    const before = await snapshot(root)
    const result = await init([".", "--host", "node", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_CONFIG_MANUAL")
    expect(await snapshot(root)).toEqual(before)
  })

  it.each([
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
  ])("honors parent lockfiles (%s) when creating missing and empty apps", async (lockfile, pm) => {
    const parent = await createProject({ [lockfile]: "" })
    await mkdir(join(parent, "empty-app"))
    for (const dir of ["missing-app", "empty-app"]) {
      const result = await runSetup<InitResult>(["init", dir, "--host", "node", "--features", "kv", "--framework", "nuxt", "--dry-run", "--json"], parent, { npm_config_user_agent: "pnpm/10.0.0" })
      expect(result.exitCode, result.stdout).toBe(0)
      expect(result.json.packageManager).toBe(pm)
      expect(result.json.scaffold?.command).toContain(`--packageManager ${pm}`)
      expect(result.json.install.command).toMatch(new RegExp(`^${pm} `))
    }
  })

  it.each([
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
  ])("uses the inherited manager from %s until the app moves outside its parent tree", async (lockfile, pm) => {
    const parent = await createProject({ [lockfile]: "" })
    const calls: string[] = []
    const result = await runSetup<InitResult>(["init", "app", "--host", "node", "--features", "kv", "--yes", "--json"], parent, { npm_config_user_agent: "pnpm/10.0.0" }, {
      spawn: async (command) => {
        calls.push(command)
        return { exitCode: 0 }
      },
    })
    expect(result.exitCode, result.stdout).toBe(0)
    expect(calls).toEqual([pm, pm])
    const command = `pnpm dlx vite-hub init app --host node --features kv --framework vite --pm ${pm} --yes`
    expect(result.json.stack.command).toBe(command)
    expect((await runSetup<StatusResult>(["status", "--json"], join(parent, "app"))).json.stack).toEqual(result.json.stack)

    const movedParent = await createProject()
    await rename(join(parent, "app"), join(movedParent, "app"))
    const status = await runSetup<StatusResult>(["status", "--json"], join(movedParent, "app"))
    expect(status.exitCode, status.stdout).toBe(0)
    expect(status.json.stack).toEqual({ command: command.replace(`--pm ${pm}`, "--pm npm"), omits: [] })
    const replay = await runSetup<InitResult>([...command.split(" ").slice(3), "--dry-run", "--json"], await createProject(), { npm_config_user_agent: "pnpm/10.0.0" })
    expect(replay.exitCode, replay.stdout).toBe(0)
    expect(replay.json.packageManager).toBe(pm)
  })

  it("reports new app files left on disk after installation fails", async () => {
    const parent = await createProject()
    const result = await init(["app", "--host", "node", "--features", "database", "--yes"], parent, async () => ({ exitCode: 1 }))
    expect(result.exitCode).toBe(1)
    expect(result.json.error).toMatchObject({ code: "SETUP_INSTALL_FAILED" })
    expect(result.json.error?.message).toContain('"drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"')
    expect(result.json.error?.fix).toContain("app files were written")
    expect(result.json.error?.fix).not.toContain("did not write")
    const files = await snapshot(join(parent, "app"))
    expect(files["package.json"]).toBeDefined()
    expect(files["server/api/health.get.ts"]).toBeDefined()
    expect(files["vite.config.ts"]).toContain("vitehub(")
  })

  it.each([false, true])("reports Nuxt scaffold output after failure (scaffolding succeeded: %s)", async (scaffoldSucceeds) => {
    const parent = await createProject()
    const config = "export default defineNuxtConfig({})\n"
    const spawn: ViteHubCliSpawn = async (_command, args) => {
      if (args.includes("init")) {
        await mkdir(join(parent, "site"))
        await writeFile(join(parent, "site/package.json"), JSON.stringify({ dependencies: { nuxt: "^5.0.0" }, type: "module" }))
        await writeFile(join(parent, "site/nuxt.config.ts"), config)
        return { exitCode: scaffoldSucceeds ? 0 : 1 }
      }
      return { exitCode: 1 }
    }
    const result = await init(["site", "--host", "node", "--features", "kv", "--framework", "nuxt", "--yes"], parent, spawn)
    expect(result.exitCode).toBe(1)
    expect(result.json.error).toMatchObject({ code: "SETUP_INSTALL_FAILED" })
    expect(result.json.error?.fix).not.toContain("did not write")
    expect(result.json.error?.fix).toContain(scaffoldSucceeds ? "app files were written" : "may have left new app files")
    expect(await readFile(join(parent, "site/nuxt.config.ts"), "utf8")).toBe(config)
    expect(existsSync(join(parent, "site/package.json"))).toBe(true)
  })

  it("refuses a folder that is not empty and holds no app", async () => {
    const parent = await createProject({ "app/notes.txt": "keep me\n" })
    const result = await init(["app", "--host", "node", "--features", "kv", "--yes"], parent)
    expect(result.exitCode).toBe(3)
    expect(result.json.error).toMatchObject({ code: "SETUP_INIT_DIR_NOT_EMPTY" })
    expect(await snapshot(join(parent, "app"))).toEqual({ "notes.txt": "keep me\n" })
  })

  it("installs the pinned packages with the package manager after writing package.json", async () => {
    const parent = await createProject()
    const calls: { command: string, args: string[], cwd?: string, manifest: boolean }[] = []
    const spawn: ViteHubCliSpawn = async (command, args, options) => {
      calls.push({ args, command, cwd: options?.cwd, manifest: existsSync(join(parent, "app/package.json")) })
      return { exitCode: 0, signal: null }
    }
    const result = await init(["app", "--host", "cloudflare", "--features", "kv", "--pm", "npm", "--yes"], parent, spawn)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages.slice(0, initPackages.vite.prod.length)).toEqual([...initPackages.vite.prod])
    expect(calls).toEqual([
      { args: ["install", ...result.json.install.packages], command: "npm", cwd: join(parent, "app"), manifest: true },
      { args: ["install", "-D", ...initPackages.vite.dev], command: "npm", cwd: join(parent, "app"), manifest: true },
    ])
    expect(result.json.stack.command).toBe("pnpm dlx vite-hub init app --host cloudflare --features kv --framework vite --pm npm --yes")
  })

  it.each([
    ["pnpm", false],
    ["yarn", false],
    ["pnpm", true],
  ] as const)("creates a Nuxt app with the pinned nuxi using %s (Nuxt 5 nightly: %s), then adopts it", async (pm, nightly) => {
    const parent = await createProject()
    const calls: string[][] = []
    let workspaceAtInstall: string | undefined
    const spawn: ViteHubCliSpawn = async (command, args) => {
      calls.push([command, ...args])
      if (args[0] === "add") workspaceAtInstall = await readFile(join(parent, "site/pnpm-workspace.yaml"), "utf8").catch(() => undefined)
      if (args.includes("init")) {
        await mkdir(join(parent, "site/server"), { recursive: true })
        await writeFile(join(parent, "site", pm === "yarn" ? "yarn.lock" : "pnpm-lock.yaml"), "")
        await writeFile(join(parent, "site/README.md"), "# Nuxt starter\n")
        const nuxt = args.includes("--nightly") ? "npm:nuxt-nightly@5.0.0-2611071848-2d8337c" : "^4.7.0"
        await writeFile(join(parent, "site/package.json"), JSON.stringify({ dependencies: { nuxt, vue: "^3.5.45", "vue-router": "^5.4.0" }, name: "site", private: true, type: "module" }))
        await writeFile(join(parent, "site/nuxt.config.ts"), "// https://nuxt.com/docs/api/configuration/nuxt-config\nexport default defineNuxtConfig({\n  compatibilityDate: '2025-07-15',\n  devtools: { enabled: true }\n})\n")
      }
      return { exitCode: 0, signal: null }
    }
    const flags = nightly ? ["--nuxt-nightly"] : []
    const result = await init(["site", "--host", "vercel", "--features", "kv", "--framework", "nuxt", ...flags, "--pm", pm, "--yes"], parent, spawn)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(calls[0]).toEqual([...(pm === "yarn" ? ["npx", "--yes"] : ["pnpm", "dlx"]), nuxiPackage, "init", "site", "--template", "gh:nuxt/starter#d4367031fe43d93d4e2a339f73b519ec35e78b38", ...(nightly ? ["--nightly", "5x"] : []), "--packageManager", pm, "--no-install", "--no-gitInit", "--no-modules"])
    expect(calls.slice(1)).toEqual([[pm, "add", ...result.json.install.packages]])
    expect(result.json.install.packages).toEqual([nightly ? "vite-hub" : "vite-hub@>=0.5.1 <1", "valibot", ...(nightly ? [] : [nuxtNitroPackage]), "@vite-hub/kv", "@upstash/redis"])
    expect(result.json).toMatchObject({ framework: "nuxt", mode: "create", scaffold: { command: expect.stringContaining(nuxiPackage) }, status: "applied" })
    const config = await readFile(join(parent, "site/nuxt.config.ts"), "utf8")
    expect(locateViteHubConfig("nuxt.config.ts", config)).toMatchObject({ ok: true, site: { form: "nuxt-module-tuple", keys: { kv: { value: true }, host: { value: "vercel" } } } })
    expect(result.json.stack.command).toBe(`pnpm dlx vite-hub init site --host vercel --features kv --framework nuxt${nightly ? " --nuxt-nightly" : ""} --pm ${pm} --yes`)
    expect(await readFile(join(parent, "site/README.md"), "utf8")).toBe("# Nuxt starter\n")
    expect(workspaceAtInstall).toBe(pm === "pnpm" && !nightly ? "allowBuilds:\n  esbuild: false\n" : undefined)
    expect((await runSetup<StatusResult>(["status", "--json"], join(parent, "site"))).json.stack).toEqual(result.json.stack)
  })

  it.each([
    [[], ["--framework", "nuxt"], [nuxtNitroPackage]],
    [["--nuxt-nightly"], ["--framework", "nuxt", "--nuxt-nightly"], []],
  ] as const)("plans a new Nuxt app with %j as Nuxt 4.7 or the Nuxt 5 nightly", async (flags, replay, nitro) => {
    const parent = await createProject()
    const result = await init(["site", "--host", "node", "--features", "kv", ...(flags.length ? [] : ["--framework", "nuxt"]), ...flags, "--dry-run"], parent)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json).toMatchObject({ framework: "nuxt", mode: "create", status: "planned" })
    expect(result.json.scaffold?.command.includes("--nightly 5x")).toBe(flags.length > 0)
    expect(result.json.install.packages).toEqual([flags.length ? "vite-hub" : "vite-hub@>=0.5.1 <1", "valibot", ...nitro, "@vite-hub/kv"])
    if (!flags.length) expect(result.json.install.command).toContain("'vite-hub@>=0.5.1 <1'")
    expect(result.json.changes.some(change => change.path === "pnpm-workspace.yaml" && change.after === "allowBuilds:\n  esbuild: false\n")).toBe(flags.length === 0)
    expect(result.json.stack.command).toBe(`pnpm dlx vite-hub init site --host node --features kv ${replay.join(" ")} --pm pnpm --yes`)
  })

  it("adds the declined builds to the parent pnpm workspace before the install", async () => {
    const workspace = "packages: [apps/*]\ncatalog: { nuxt: '^4.7.0' }\n"
    const parent = await createProject({ "apps/.keep": "", "pnpm-workspace.yaml": workspace })
    const args = ["apps/site", "--framework", "nuxt", "--host", "node", "--features", "kv"]
    const plan = await init([...args, "--dry-run"], parent)
    expect(plan.exitCode, plan.stdout).toBe(0)
    expect(plan.json.changes.find(change => change.path === "../../pnpm-workspace.yaml")).toMatchObject({ before: workspace, kind: "patch" })
    const atInstall: string[] = []
    const result = await init([...args, "--yes"], parent, async (_command, args) => {
      if (args.includes("init")) {
        await mkdir(join(parent, "apps/site"))
        await writeFile(join(parent, "apps/site/package.json"), JSON.stringify({ dependencies: { nuxt: "^4.7.0" } }))
        await writeFile(join(parent, "apps/site/nuxt.config.ts"), "export default defineNuxtConfig({})\n")
        return { exitCode: 0 }
      }
      expect(existsSync(join(parent, "apps/site/pnpm-workspace.yaml"))).toBe(false)
      atInstall.push(await readFile(join(parent, "pnpm-workspace.yaml"), "utf8"))
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(0)
    expect(atInstall.map(text => parse(text))).toEqual([{ ...parse(workspace), allowBuilds: { esbuild: false } }])
  })

  it.each([
    ["apps/site", "../../pnpm-workspace.yaml", "{ packages: [apps/*] }"],
    ["examples/site", "pnpm-workspace.yaml", "packages: [apps/*]\nallowBuilds: { esbuild: false }\n"],
    ["apps/site", "pnpm-workspace.yaml", "packages: [apps/*, '!apps/site']\n"],
  ])("writes the policy for %s at %s (workspace: %j)", async (target, policyPath, workspace) => {
    const parent = await createProject({ "pnpm-workspace.yaml": workspace })
    const result = await init([target, "--host", "node", "--features", "workflow", "--pm", "pnpm", "--yes"], parent, async () => {
      const policy = await readFile(join(parent, target, policyPath), "utf8")
      expect(parse(policy)).toMatchObject({ allowBuilds: { "@swc/core": false, "cbor-extract": false, esbuild: false } })
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.changes).toContainEqual(expect.objectContaining({ path: policyPath }))
    if (policyPath === "pnpm-workspace.yaml") expect(await readFile(join(parent, "pnpm-workspace.yaml"), "utf8")).toBe(workspace)
  })

  it.each([
    ["node", { "@swc/core": false, "cbor-extract": false, "esbuild": false }],
    ["cloudflare", { "@swc/core": false, "cbor-extract": false, "esbuild": false, "workerd": false }],
  ] as const)("declines the build scripts of a new Vite app with Workflow on %s before the install", async (host, allowBuilds) => {
    const parent = await createProject()
    const atInstall: string[] = []
    const spawn: ViteHubCliSpawn = async () => {
      atInstall.push(await readFile(join(parent, "app/pnpm-workspace.yaml"), "utf8"))
      return { exitCode: 0 }
    }
    const result = await init(["app", "--host", host, "--features", "workflow", "--yes"], parent, spawn)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(atInstall).toHaveLength(2)
    for (const text of atInstall) expect(parse(text)).toEqual({ allowBuilds })
  })

  it("rejects --nuxt-nightly for a Vite app", async () => {
    const parent = await createProject()
    const result = await init(["site", "--host", "node", "--features", "kv", "--framework", "vite", "--nuxt-nightly", "--dry-run"], parent)
    expect(result.exitCode, result.stdout).not.toBe(0)
    expect(result.json.error?.message).toContain("--nuxt-nightly needs --framework nuxt.")
  })

  it.each([undefined, "latest", "6.0.0", "npm:nuxt-nightly@latest"])("rejects a scaffold without a supported Nuxt version (%s)", async (nuxt) => {
    const parent = await createProject()
    const files = {
      "package.json": JSON.stringify({ dependencies: { nuxt }, type: "module" }),
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    }
    const calls: string[] = []
    const result = await init(["site", "--host", "node", "--features", "kv", "--framework", "nuxt", "--yes"], parent, async (command) => {
      calls.push(command)
      await mkdir(join(parent, "site"), { recursive: true })
      for (const [file, text] of Object.entries(files)) await writeFile(join(parent, "site", file), text)
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_INIT_NUXT_VERSION")
    expect(result.json.error?.fix).toContain("scaffold files remain")
    expect(calls).toHaveLength(1)
    expect(await snapshot(join(parent, "site"))).toEqual(files)
  })

  it.each([
    "5", "5.x", "5.*", "5.1", "~5.1", "^5.1.2", "=5.1.2+local",
    ">=5.0.0 <6.0.0", ">=5.1 <6", "5.1.0 - 5.3.0", "^5.1 || ~5.3",
    "^5.1.0-beta.2", ">=5.1.0-beta.2 <5.1.0", ">=5.0.0-0 <6.0.0-0",
    "npm:nuxt@5.x", "npm:nuxt-nightly@5.0.0-2611071848-2d8337c",
  ])("adopts an existing Nuxt app with the supported range %s", async (nuxt) => {
    for (const dependencyKey of ["dependencies", "devDependencies"]) {
      const manifest = JSON.stringify({ [dependencyKey]: { nuxt }, type: "module" })
      const root = await createProject({
        "package.json": manifest,
        "nuxt.config.ts": "export default defineNuxtConfig({})\n",
      })
      const result = await init([".", "--host", "node", "--features", "kv", "--no-install", "--yes"], root)
      expect(result.exitCode, result.stdout).toBe(0)
      expect(result.json.install.packages).not.toContain(nuxtNitroPackage)
      const config = await readFile(join(root, "nuxt.config.ts"), "utf8")
      expect(locateViteHubConfig("nuxt.config.ts", config)).toMatchObject({ ok: true, site: { keys: { kv: { value: true }, host: { value: "node" } } } })
      expect(await readFile(join(root, "package.json"), "utf8")).toBe(manifest)
    }
  })

  it.each(["4.7.0", "^4.7.0", "~4.7.2", ">=4.7.0 <5.0.0", "^4.7.0 || ^5.0.0-0", "npm:nuxt@^4.7.0"])("adopts a Nuxt %s app and installs nitro when the app does not declare it", async (nuxt) => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { nuxt }, type: "module" }),
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    })
    const calls: string[][] = []
    const result = await init([".", "--host", "node", "--features", "kv", "--pm", "pnpm", "--yes"], root, async (command, args) => {
      calls.push([command, ...args])
      return { exitCode: 0 }
    })
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages.slice(0, initPackages.nuxt.prod.length + 1)).toEqual(["vite-hub@>=0.5.1 <1", ...initPackages.nuxt.prod.slice(1), nuxtNitroPackage])
    expect(calls).toEqual([["pnpm", "add", ...result.json.install.packages]])
    const config = await readFile(join(root, "nuxt.config.ts"), "utf8")
    expect(locateViteHubConfig("nuxt.config.ts", config)).toMatchObject({ ok: true, site: { keys: { kv: { value: true }, host: { value: "node" } } } })
  })

  it.each([
    { dependencies: { nitro: "3.0.261103-rc", nuxt: "^4.7.0" } },
    { dependencies: { nitro: "3.0.261211-rc", nuxt: "^4.7.0" } },
    { dependencies: { nitro: "^3.0.261211-rc", nuxt: "^4.7.0" } },
    { dependencies: { nuxt: "^4.7.0" }, devDependencies: { nitro: "^3.0.261103-rc" } },
  ])("adopts a Nuxt 4.7 app that declares nitro without installing nitro again (%j)", async (dependencies) => {
    const manifest = JSON.stringify({ ...dependencies, type: "module" })
    const root = await createProject({
      "package.json": manifest,
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    })
    const result = await init([".", "--host", "node", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(0)
    expect(result.json.install.packages.some(spec => spec.startsWith("nitro"))).toBe(false)
    expect(await readFile(join(root, "package.json"), "utf8")).toBe(manifest)
  })

  it.each([
    { dependencies: { nitro: "3.0.0" } },
    { devDependencies: { nitro: "3.0.261102-rc" } },
    { dependencies: { nitro: "^3.0.0" } },
    { dependencies: { nitro: "^3.0.261103-rc" }, devDependencies: { nitro: "3.0.0" } },
  ])("rejects an incompatible Nitro declaration before writing files (%j)", async ({ dependencies, devDependencies }) => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { nuxt: "4.7.0", ...dependencies }, devDependencies }),
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
    })
    const before = await snapshot(root)
    const result = await init([".", "--host", "node", "--features", "kv", "--no-install", "--yes"], root)
    expect(result.exitCode, result.stdout).toBe(3)
    expect(result.json.error?.code).toBe("SETUP_INIT_NITRO_VERSION")
    expect(result.json.error?.fix).toContain("^3.0.261103-rc")
    expect(await snapshot(root)).toEqual(before)
  })

  it.each(["dependencies", "devDependencies"])("rejects an existing Nuxt app without a supported Nuxt version in %s before any install or write", async (dependencyKey) => {
    for (const nuxt of [
      undefined, "^4.6.4", "^4.0.0", "4.7.0-alpha.1", ">=4.7.0", "^4.7.0 || 6.0.0", "latest", "*", "npm:nuxt-nightly@latest", "npm:other@5.0.0",
      "6.x", ">=5.0.0", ">=5.0.0 <=6.0.0", "5.x || 6.0.0", "5.x || 6.0.0-beta.1",
      ">=5.0.0 <6.0.0-beta.2", ">=5.0.0 <5.0.0", "<0.0.0-0", "not a range",
    ]) {
      const root = await createProject({
        "package.json": JSON.stringify({ [dependencyKey]: { nuxt }, type: "module" }),
        "nuxt.config.ts": "export default defineNuxtConfig({})\n",
      })
      const before = await snapshot(root)
      const calls: string[] = []
      const result = await init([".", "--host", "node", "--features", "kv", "--yes"], root, async (command) => {
        calls.push(command)
        return { exitCode: 0 }
      })
      expect(result.exitCode, result.stdout).toBe(3)
      expect(result.json.error?.code).toBe("SETUP_INIT_NUXT_VERSION")
      expect(result.json.error?.fix).not.toContain("scaffold files")
      expect(result.json.error?.fix).toContain("pnpm add nuxt@^4.7.0 nitro")
      expect(calls).toEqual([])
      expect(await snapshot(root)).toEqual(before)
    }
  })

  it("scaffolds without installing a direct H3 dependency", () => {
    expect(initPackages.vite).toEqual({ prod: ["vite-hub", "nitro@3.0.261103-rc", "valibot"], dev: ["vite@^8", "typescript@^6", "@types/node@^24"] })
    expect(initPackages.nuxt).toEqual({ prod: ["vite-hub", "valibot"], dev: [] })
  })
})
