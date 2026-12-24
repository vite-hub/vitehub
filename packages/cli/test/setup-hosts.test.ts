import { existsSync } from "node:fs"
import { readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { editViteHubConfig, locateViteHubConfig } from "@vite-hub/internal/config-edit"
import { featureConfigKeys, featureIds, features, featureSupport } from "@vite-hub/internal/features"
import { describe, expect, it } from "vitest"

import { createProject, fakePackageManager, runSetup } from "./setup-helpers.ts"
import { hostApi } from "./support/host.ts"
import { readText, snapshot } from "./support/temp.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import type { SetupAddPlan, SetupError, SetupLinkResult, SetupMissing, SetupReference, SetupRemovePlan, SetupStatus } from "../src/setup/index.ts"

const docsHosts = fileURLToPath(new URL("../../../fixtures/docs-hosts/", import.meta.url))
const manifest = JSON.stringify({ name: "my-app", type: "module" })

type Host = Exclude<ViteHubHost, "dev">

interface HostForm {
  host: Host
  framework: "vite" | "nuxt"
  configFile: "vite.config.ts" | "nuxt.config.ts"
  config: () => Promise<string>
}

const viteFixtures: Record<Host, string> = {
  "aws-lambda": "aws-lambda",
  cloudflare: "cloudflare",
  deno: "deno",
  netlify: "netlify",
  node: "node-self-hosted",
  vercel: "vercel",
}
const hosts = Object.keys(viteFixtures) as Host[]

const forms: HostForm[] = hosts.flatMap(host => [
  { config: () => readText(join(docsHosts, viteFixtures[host]), "vite.config.ts"), configFile: "vite.config.ts", framework: "vite", host },
  {
    config: async () => {
      const nuxt = await readText(docsHosts, "installation/nuxt.config.ts")
      const edited = editViteHubConfig("nuxt.config.ts", nuxt, [{ key: "host", op: "set", value: host }])
      if (!edited.ok) throw new Error(edited.reason)
      return edited.code
    },
    configFile: "nuxt.config.ts",
    framework: "nuxt",
    host,
  },
] as const)

const developerInputs: Record<string, readonly string[]> = {
  "blob.driver": ["--option", "blob.driver=s3", "--option", "blob.bucket=app-assets"],
  "console.auth": ["--option", "console.auth=false"],
  "database.connection": ["--option", "database.connection.url=libsql://example.com"],
  "i18n.locales": ["--option", 'i18n.locales=["en","es"]'],
  "mcp.auth": ["--option", "mcp.auth=false"],
  "sandbox.tasks.driver": ["--option", "sandbox.tasks.driver=vercel"],
  "workspace.store": ["--option", "workspace.store.driver=github", "--option", "workspace.store.repo=owner/repo"],
}

type AddResult = SetupAddPlan & { error?: SetupError, missing?: SetupMissing[], rerun?: string }

async function project(form: HostForm, id?: FeatureId): Promise<string> {
  let code = await form.config()
  if (id === "blob" && form.framework === "vite" && form.host === "aws-lambda") {
    const edited = editViteHubConfig(form.configFile, code, [{ key: "blob", op: "delete" }])
    if (!edited.ok) throw new Error(edited.reason)
    code = edited.code
  }
  if (id === "observability" && form.host === "netlify") {
    const edited = editViteHubConfig(form.configFile, code, [{ key: "agent", op: "set", value: false }])
    if (!edited.ok) throw new Error(edited.reason)
    code = edited.code
  }
  return await createProject({ "package.json": manifest, [form.configFile]: code })
}

async function add(args: readonly string[], root: string, spawn?: ViteHubCliSpawn) {
  return await runSetup<AddResult>(["add", ...args, ...(spawn ? [] : ["--no-install"]), "--yes", "--json"], root, {}, { spawn })
}

function rerunArgs(rerun: string): string[] {
  return rerun.split(" ").slice(2).filter(arg => !["--no-install", "--yes", "--json"].includes(arg))
}

async function addFeature(id: FeatureId, root: string, extra: readonly string[] = [], spawn?: ViteHubCliSpawn): Promise<{ args: string[], first: AddResult, firstExit: number, result: AddResult }> {
  const first = await add([id, ...extra], root, spawn)
  expect(first.loadConfig).not.toHaveBeenCalled()
  if (first.exitCode !== 2) return { args: [id, ...extra], first: first.json, firstExit: first.exitCode, result: first.json }
  let args: string[]
  if (first.json.rerun) {
    expect(first.json.rerun).toMatch(/^vitehub add /u)
    args = rerunArgs(first.json.rerun)
  }
  else {
    const fields = (first.json.missing ?? []).map(item => item.field)
    for (const field of fields) expect(developerInputs, `${id} asks for ${field}`).toHaveProperty([field])
    args = [id, ...extra, ...fields.flatMap(field => developerInputs[field]!)]
  }
  const second = await add(args, root, spawn)
  expect(second.exitCode, `${id} ${args.join(" ")}: ${JSON.stringify(second.json.error)}`).toBe(0)
  return { args, first: first.json, firstExit: 2, result: second.json }
}

it.each(forms)("adds the Content starter without a content key on $host ($framework)", async (form) => {
  const root = await project(form)
  const { first, result } = await addFeature("content", root)
  expect(first.missing?.map(item => item.field) ?? []).not.toContain("workspace.store")
  expect(result.status).toBe("applied")
  expect(existsSync(join(root, "server/content.ts"))).toBe(true)
  const located = locateViteHubConfig(form.configFile, await readText(root, form.configFile))
  expect(located).toMatchObject({ ok: true })
  expect(located).not.toHaveProperty(["site", "keys", "content"])
  expect(located).not.toHaveProperty(["site", "keys", "workspace"])
  const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
  expect(status.features.find(item => item.id === "content")?.enabled).toBe("on")
})

it.each(forms.filter(({ host }) => host === "aws-lambda" || host === "deno" || host === "netlify"))("writes the GitHub Workspace store from the hint on $host ($framework)", async (form) => {
  const root = await project(form)
  const first = await add(["workspace"], root)

  expect(first.exitCode).toBe(2)
  expect(first.json.error?.code).toBe("SETUP_INPUT_NEEDED")
  expect(first.json.rerun).toBeUndefined()
  const options = Array.from((first.json.error?.fix ?? "").matchAll(/`--option ([^`]+)`/gu), ([, option]) => option)
  expect(options).toEqual(["workspace.store.driver=github", "workspace.store.repo=<owner>/<repo>"])

  const second = await add(["workspace", ...options.flatMap(option => ["--option", option.replace("<owner>/<repo>", "example/app")])], root)
  expect(second.exitCode, JSON.stringify(second.json.error)).toBe(0)
  expect(second.json.status).toBe("applied")
  const config = await readText(root, form.configFile)
  const located = locateViteHubConfig(form.configFile, config)
  expect(located).toHaveProperty(["site", "keys", "workspace", "value", "store"], { driver: "github", repo: "example/app" })
})

describe.each(forms)("setup commands on $host ($framework)", (form) => {
  it("reads the host from config and the support of every feature from the catalog", async () => {
    const root = await project(form)

    const { exitCode, json, loadConfig } = await runSetup<SetupStatus>(["status", "--json"], root)

    expect(exitCode).toBe(0)
    expect(loadConfig).not.toHaveBeenCalled()
    expect(json.framework).toBe(form.framework)
    expect(json.host).toEqual({ name: form.host, source: "config" })
    expect(json.config).toMatchObject({ file: form.configFile })
    expect(json.features.map(item => item.id)).toEqual([...featureIds])
    for (const item of json.features) expect(item.support, item.id).toEqual(featureSupport(item.id, form.host))
  })

  it("adds every supported feature once and rejects the unsupported ones", async () => {
    const results: Record<string, string> = {}
    for (const id of featureConfigKeys) {
      const support = featureSupport(id, form.host)
      const root = await project(form, id)
      const before = await readText(root, form.configFile)

      if (support.level === "unsupported") {
        const { exitCode, json } = await add([id], root)
        expect(exitCode, id).toBe(3)
        expect(json.error, id).toMatchObject({ code: "SETUP_FEATURE_UNSUPPORTED" })
        expect(await readText(root, form.configFile), id).toBe(before)
        expect(existsSync(join(root, ".vitehub")), id).toBe(false)
        results[id] = "unsupported: exit 3"
        continue
      }

      const { args, first, firstExit, result } = await addFeature(id, root)
      if (support.level === "explicit") {
        expect(firstExit, `${id} without ${support.option}`).toBe(2)
        expect(first.error?.code, id).toBe("SETUP_INPUT_NEEDED")
        expect(first.missing?.map(item => item.field), id).toContain(support.option)
      }
      else {
        expect([0, 2], `${id}: ${JSON.stringify(first.error)}`).toContain(firstExit)
      }
      if (firstExit === 2) expect(first.changes ?? [], id).toEqual([])

      const after = await readText(root, form.configFile)
      if (result.status === "applied") {
        const patch = result.changes.find(change => change.path === form.configFile)
        expect(patch, id).toMatchObject({ after, before, kind: "patch" })
        expect(patch!.diff, id).toMatch(new RegExp(`^\\+.*\\b${id}: (true|\\{)`, "mu"))
      }
      else {
        expect(result.status, id).toBe("unchanged")
        expect(after, id).toBe(before)
      }
      const status = (await runSetup<SetupStatus>(["status", "--json"], root)).json
      expect(status.features.find(item => item.id === id)?.enabled, id).toBe("on")

      const again = await add(args, root)
      expect(again.exitCode, id).toBe(0)
      expect(again.json, id).toMatchObject({ changes: [], status: "unchanged" })
      expect(await readText(root, form.configFile), id).toBe(after)
      results[id] = `${support.level}: ${firstExit === 0 ? result.status : `exit 2, then ${first.rerun ? "rerun" : "developer input"}`}`
    }
    expect(Object.keys(results)).toEqual([...featureConfigKeys])
  }, 60_000)

  it("gives back the original bytes when remove follows add, for every supported feature", async () => {
    const results: Record<string, string> = {}
    for (const id of featureConfigKeys) {
      if (featureSupport(id, form.host).level === "unsupported") continue
      const root = await project(form, id)
      const before = (await runSetup<SetupStatus>(["status", "--json"], root)).json.features
      const status = before.find(item => item.id === id)!
      if (status.reason === "config" || status.enabled === "on") {
        results[id] = `skipped: ${status.enabled} by ${status.reason}`
        continue
      }
      const on = before.filter(item => item.enabled === "on")
      const declared = (names: string[]) => Object.fromEntries(names.map(name => [name, "1.0.0"]))
      const devNames = new Set(on.flatMap(item => features[item.id].devPackages))
      const prod = declared(on.flatMap(item => item.missingPackages).filter(name => !devNames.has(name)))
      const dev = declared([...devNames])
      await writeFile(join(root, "package.json"), JSON.stringify({ name: "my-app", type: "module", ...(Object.keys(prod).length ? { dependencies: prod } : {}), ...(Object.keys(dev).length ? { devDependencies: dev } : {}) }))
      const original = await snapshot(root)
      const pm = fakePackageManager(root)
      const added = await addFeature(id, root, features[id].definition ? ["--name", "demo"] : [], pm.spawn)
      expect(added.result.status, id).toBe("applied")

      const optionFeatures = added.args.flatMap((arg, index) => added.args[index - 1] === "--option" ? [arg.split(".")[0] as FeatureId] : [])
      const ids = [...new Set([...added.result.features, ...optionFeatures])]
      const removeArgs = ["remove", ...ids, "--yes", "--json"]
      let removed = await runSetup<SetupRemovePlan & { error?: SetupError, references?: SetupReference[] }>(removeArgs, root, {}, { spawn: pm.spawn })
      const usedByFixture = removed.exitCode === 3 && removed.json.error?.code === "SETUP_FEATURE_IN_USE"
      if (usedByFixture) {
        expect(removed.json.references?.map(item => item.file), id).toEqual([form.configFile])
        expect(await readText(root, form.configFile), id).not.toBe(original[form.configFile])
        removed = await runSetup(["remove", ...ids, "--force", "--yes", "--json"], root, {}, { spawn: pm.spawn })
      }

      expect(removed.exitCode, `${id}: ${JSON.stringify(removed.json.error)}`).toBe(0)
      expect(removed.loadConfig).not.toHaveBeenCalled()
      expect(removed.json.turnedOff, id).toEqual(expect.arrayContaining([...added.result.features, ...added.result.implied]))
      if (usedByFixture) {
        const { "package.json": _manifest, ...rest } = original
        expect(await snapshot(root), id).toMatchObject(rest)
        results[id] = `used by the fixture config: exit 3, then --force`
        continue
      }
      expect(await snapshot(root), id).toEqual(original)
      expect(await readdir(root), id).toEqual(expect.not.arrayContaining(["server"]))
      results[id] = `${added.result.changes.length} changes, ${pm.calls.length} package manager calls`
    }
    expect(Object.values(results).filter(result => !result.startsWith("skipped")).length).toBeGreaterThan(8)
  }, 60_000)

  it("links the project on the host and unlinks it", async () => {
    const root = await project(form)
    const token = "test-token-hosts"
    const cloudflareAccount = "023e105f4ecef8ad9ca31a8372d0c353"
    const api = hostApi({
      [`GET https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/workers/workers/my-app`]: { fixture: "cloudflare-worker.json" },
      "GET https://api.netlify.com/api/v1/sites": { fixture: "netlify-sites.json" },
      "GET https://api.vercel.com/v9/projects/my-app": { fixture: "vercel-project.json" },
    })
    const env: Record<Host, NodeJS.ProcessEnv> = {
      cloudflare: { CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_API_TOKEN: token },
      "aws-lambda": {},
      deno: {},
      netlify: { NETLIFY_AUTH_TOKEN: token },
      node: {},
      vercel: { VERCEL_TEAM_ID: "team_a1b2c3d4e5f6g7h8i9j0", VERCEL_TOKEN: token },
    }

    const linked = await runSetup<SetupLinkResult & { error?: SetupError }>(["link", "--json"], root, env[form.host], { fetch: api.fetch })
    expect(linked.stdout).not.toContain(token)
    for (const request of api.requests) expect(request.authorization).toBe(`Bearer ${token}`)
    const supportsLink = form.host !== "node" && form.host !== "aws-lambda"
    if (!supportsLink) {
      expect(linked.exitCode).toBe(3)
      expect(linked.json.error?.code).toBe("SETUP_LINK_HOST_UNSUPPORTED")
      expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
    }
    else {
      expect(linked.exitCode, JSON.stringify(linked.json.error)).toBe(0)
      expect(linked.json.link).toMatchObject({ host: form.host, project: { name: "my-app" }, verified: form.host !== "deno" })
      expect(api.requests).toHaveLength(form.host === "deno" ? 0 : 1)
      expect(await readText(root, ".vitehub/link.json")).not.toContain(token)
      const status = (await runSetup<SetupStatus & { link: unknown }>(["status", "--json"], root, env[form.host])).json
      expect(status.link).toMatchObject({ host: form.host, project: { name: "my-app" } })
    }

    const unlinked = await runSetup<{ removed: boolean }>(["unlink", "--json"], root)
    expect(unlinked.exitCode).toBe(0)
    expect(unlinked.json.removed).toBe(supportsLink)
    expect(existsSync(join(root, ".vitehub/link.json"))).toBe(false)
    expect((await runSetup<{ removed: boolean }>(["unlink", "--json"], root)).json.removed).toBe(false)
  })
})
