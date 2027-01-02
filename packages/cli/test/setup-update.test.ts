import { existsSync } from "node:fs"
import { chmod, symlink } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { createProject, runSetup } from "./setup-helpers.ts"
import { readJson, readText } from "./support/temp.ts"

import type { SetupUpdatePlan } from "../src/setup/index.ts"

const sha = "01898b8161a1b2c3d4e5f60718293a4b5c6d7e8f"
const preview = (name: string) => `https://pkg.pr.new/vite-hub/vitehub/${name}@${sha.slice(0, 7)}`

function registry(published: Record<string, string>) {
  const requests: string[] = []
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    requests.push(`${init?.method ?? "GET"} ${url}`)
    const npm = /^https:\/\/registry\.npmjs\.org\/(.+)\/latest$/u.exec(url)
    const name = npm ? decodeURIComponent(npm[1]!) : url.match(/^https:\/\/pkg\.pr\.new\/vite-hub\/vitehub\/(.+)@[0-9a-f]+$/u)?.[1]
    if (!name || !(name in published)) return new Response("Not found", { status: 404 })
    return npm ? Response.json({ name, version: published[name] }) : new Response(null, { status: 200 })
  }) as typeof globalThis.fetch
  return { fetch, requests }
}

const workspaceYaml = `packages:
  - site
  - cli

catalog:
  vite-hub: ^0.0.4
  vue: ^3.5.0

overrides:
  # vitehub:start
  "vite-hub": https://pkg.pr.new/vite-hub/vitehub/vite-hub@caff6eb
  "@vite-hub/env": https://pkg.pr.new/vite-hub/vitehub/@vite-hub/env@caff6eb
  "@vite-hub/kit": https://pkg.pr.new/vite-hub/vitehub/@vite-hub/kit@caff6eb
  # vitehub:end
  # Keep one h3.
  h3: 2.0.8

minimumReleaseAgeExclude:
  - 'comark@0.9.0'
  - 'vite-hub@0.0.4'
  - '@vite-hub/env@0.0.4 || 0.1.0'
  - nostics@1.4.0
`

async function pnpmWorkspace() {
  return await createProject({
    "cli/package.json": `${JSON.stringify({ devDependencies: { "@vite-hub/cli": "0.0.4" }, name: "cli" }, null, 2)}\n`,
    "package.json": `${JSON.stringify({ name: "evals", packageManager: "pnpm@11.18.0", private: true }, null, 2)}\n`,
    "pnpm-workspace.yaml": workspaceYaml,
    "site/package.json": `${JSON.stringify({ dependencies: { "@vite-hub/agent": "^0.0.4", "nuxt": "^5.0.0", "vite-hub": "catalog:" }, name: "site" }, null, 2)}\n`,
  })
}

const released = { "@vite-hub/agent": "0.1.0", "@vite-hub/cli": "0.1.0", "@vite-hub/env": "0.1.0", "vite-hub": "0.1.0" }

describe("vitehub update", () => {
  it("moves every ViteHub dependency, catalog entry, and override of a pnpm workspace to the npm release", async () => {
    const root = await pnpmWorkspace()
    const { fetch } = registry(released)
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup<SetupUpdatePlan>(["update", "--json"], root, {}, { fetch, spawn })

    expect(result.exitCode, result.stderr + result.stdout).toBe(0)
    expect(result.json).toMatchObject({
      install: { command: "pnpm update --recursive vite-hub \"@vite-hub/*\"" },
      packages: { "@vite-hub/agent": "^0.1.0", "@vite-hub/cli": "0.1.0", "@vite-hub/env": "0.1.0", "vite-hub": "^0.1.0" },
      status: "applied",
      target: { version: "0.1.0" },
    })
    expect(result.json.changes.map(change => change.path)).toEqual(["cli/package.json", "site/package.json", "pnpm-workspace.yaml"])
    expect(spawn).toHaveBeenCalledWith("pnpm", ["update", "--recursive", "vite-hub", "@vite-hub/*"], expect.objectContaining({ cwd: root, stdout: "stderr" }))
    expect((await readJson<{ dependencies: unknown }>(root, "site/package.json")).dependencies).toEqual({ "@vite-hub/agent": "^0.1.0", "nuxt": "^5.0.0", "vite-hub": "catalog:" })
    expect((await readJson<{ devDependencies: unknown }>(root, "cli/package.json")).devDependencies).toEqual({ "@vite-hub/cli": "0.1.0" })
    expect(await readText(root, "pnpm-workspace.yaml")).toBe(`packages:
  - site
  - cli

catalog:
  vite-hub: ^0.1.0
  vue: ^3.5.0

overrides:
  # vitehub:start
  "vite-hub": 0.1.0
  "@vite-hub/env": 0.1.0
  # vitehub:end
  # Keep one h3.
  h3: 2.0.8

minimumReleaseAgeExclude:
  - 'vite-hub'
  - '@vite-hub/*'
  - 'comark@0.9.0'
  - nostics@1.4.0
`)
  })

  it("moves every ViteHub package to one pkg.pr.new build with --preview, under the 7 character commit its packages use for each other", async () => {
    const root = await pnpmWorkspace()
    const { fetch, requests } = registry({ ...released, "@vite-hub/kit": "0.0.0" })
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup<SetupUpdatePlan>(["update", "--preview", sha, "--json"], root, {}, { fetch, spawn })

    expect(result.exitCode, result.stderr + result.stdout).toBe(0)
    expect(result.json.target).toEqual({ preview: sha.slice(0, 7) })
    expect(requests.every(request => request.startsWith("HEAD https://pkg.pr.new/"))).toBe(true)
    expect((await readJson<{ dependencies: Record<string, string> }>(root, "site/package.json")).dependencies["@vite-hub/agent"]).toBe(preview("@vite-hub/agent"))
    expect((await readJson<{ devDependencies: Record<string, string> }>(root, "cli/package.json")).devDependencies["@vite-hub/cli"]).toBe(preview("@vite-hub/cli"))
    const yaml = await readText(root, "pnpm-workspace.yaml")
    expect(yaml).toContain(`  vite-hub: ${preview("vite-hub")}\n`)
    expect(yaml).toContain(`  "@vite-hub/kit": ${preview("@vite-hub/kit")}\n`)
    expect(yaml.endsWith("\n# pkg.pr.new builds depend on other pkg.pr.new builds.\nblockExoticSubdeps: false\n")).toBe(true)
    expect(yaml).toContain("  - 'vite-hub@0.0.4'\n")
  })

  it("prints the diff and the install command without writing with --dry-run", async () => {
    const root = await pnpmWorkspace()
    const { fetch } = registry(released)
    const result = await runSetup(["update", "--dry-run"], root, {}, { fetch })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toContain("--- a/site/package.json\n+++ b/site/package.json")
    expect(result.stdout).toContain("-    \"@vite-hub/agent\": \"^0.0.4\",\n+    \"@vite-hub/agent\": \"^0.1.0\",")
    expect(result.stdout).toContain("Install: pnpm update --recursive vite-hub \"@vite-hub/*\"\n")
    expect(await readText(root, "pnpm-workspace.yaml")).toBe(workspaceYaml)
  })

  it("changes nothing when a dependency is missing from the target", async () => {
    const root = await pnpmWorkspace()
    const { fetch } = registry({ "@vite-hub/cli": "0.1.0", "@vite-hub/env": "0.1.0", "vite-hub": "0.1.0" })
    const result = await runSetup<{ error: { code: string, why: string } }>(["update", "--json"], root, {}, { fetch })

    expect(result.exitCode).toBe(1)
    expect(result.json.error.code).toBe("CLI_UPDATE_PACKAGE_MISSING")
    expect(result.json.error.why).toContain("@vite-hub/agent, which npm does not have")
    expect(await readText(root, "pnpm-workspace.yaml")).toBe(workspaceYaml)
  })

  it("updates npm overrides to match their direct dependencies and runs npm install", async () => {
    const manifest = {
      dependencies: { "@vite-hub/kv": "~0.0.4", "vite-hub": "https://pkg.pr.new/vite-hub/vitehub/vite-hub@caff6eb" },
      name: "app",
      overrides: { "@vite-hub/kv": "~0.0.4", "@vite-hub/runtime": "0.0.4", "vite-hub": { ".": "https://pkg.pr.new/vite-hub/vitehub/vite-hub@caff6eb", "@vite-hub/env": "0.0.4" } },
    }
    const root = await createProject({ "package-lock.json": "{}", "package.json": `${JSON.stringify(manifest, null, "\t")}\n` })
    const { fetch } = registry({ "@vite-hub/env": "0.1.0", "@vite-hub/kv": "0.1.0", "@vite-hub/runtime": "0.1.0", "vite-hub": "0.1.0" })
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup(["update"], root, {}, { fetch, spawn })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toBe("Moved 4 ViteHub packages to 0.1.0. Changed package.json.\n")
    expect(spawn).toHaveBeenCalledWith("npm", ["install"], expect.any(Object))
    expect(await readText(root, "package.json")).toBe(`${JSON.stringify({
      dependencies: { "@vite-hub/kv": "~0.1.0", "vite-hub": "^0.1.0" },
      name: "app",
      overrides: { "@vite-hub/kv": "~0.1.0", "@vite-hub/runtime": "0.1.0", "vite-hub": { ".": "^0.1.0", "@vite-hub/env": "0.1.0" } },
    }, null, "\t")}\n`)
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false)
  })

  it("adds the release-age patterns to a pnpm project without a workspace file", async () => {
    const root = await createProject({ "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" }, packageManager: "pnpm@11.18.0" }) })
    const { fetch } = registry(released)
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup(["update", "--no-install"], root, {}, { fetch, spawn })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toBe("Moved 1 ViteHub package to 0.1.0. Changed package.json, pnpm-workspace.yaml.\nInstall the packages: pnpm update vite-hub \"@vite-hub/*\"\n")
    expect(spawn).not.toHaveBeenCalled()
    expect(await readText(root, "pnpm-workspace.yaml")).toBe("# Let new ViteHub releases install without waiting for minimumReleaseAge.\nminimumReleaseAgeExclude:\n  - 'vite-hub'\n  - '@vite-hub/*'\n")
  })

  it("updates the whole workspace from a workspace package", async () => {
    const root = await pnpmWorkspace()
    const { fetch } = registry(released)
    const result = await runSetup<SetupUpdatePlan>(["update", "--no-install", "--json"], join(root, "site"), {}, { fetch })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.root).toBe(root)
    expect((await readJson<{ devDependencies: Record<string, string> }>(root, "cli/package.json")).devDependencies["@vite-hub/cli"]).toBe("0.1.0")
  })

  it("updates the whole npm workspace from a workspace package", async () => {
    const root = await createProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ name: "shop", overrides: { "@vite-hub/env": "0.0.4" }, workspaces: ["apps/*"] }),
      "apps/admin/package.json": JSON.stringify({ dependencies: { "@vite-hub/kv": "^0.0.4" }, name: "admin" }),
      "apps/site/package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" }, name: "site" }),
    })
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup<SetupUpdatePlan>(["update", "--json"], join(root, "apps/site"), {}, { ...registry({ ...released, "@vite-hub/kv": "0.1.0" }), spawn })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.root).toBe(root)
    expect(result.json.changes.map(change => change.path)).toEqual(["package.json", "apps/admin/package.json", "apps/site/package.json"])
    expect(spawn).toHaveBeenCalledWith("npm", ["install"], expect.objectContaining({ cwd: root }))
  })

  it("applies recursive and literal exclusions while keeping explicitly included hidden packages", async () => {
    const manifest = JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" } })
    const root = await createProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ workspaces: ["{apps,tools}/*", "apps/.hidden", "apps/web/test/*", "!**/test/**", "!tools/old/"] }),
      "apps/.hidden/package.json": manifest,
      "apps/web/package.json": manifest,
      "apps/web/test/fixture/package.json": manifest,
      "tools/old/package.json": manifest,
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], join(root, "apps/web"), {}, registry(released))

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.changes.map(change => change.path)).toEqual(["apps/.hidden/package.json", "apps/web/package.json"])
  })

  it("keeps a preview package reached through a directory link that the recursive exclusion skips", async () => {
    const root = await createProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ workspaces: ["linked/*", "apps/*", "!**/web"] }),
      "apps/web/package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" } }),
    })
    await symlink(join(root, "apps"), join(root, "linked"), "junction")
    const result = await runSetup<SetupUpdatePlan>(["update", "--preview", sha, "--dry-run", "--json"], root, {}, registry(released))

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.changes.map(change => change.path)).toEqual(["linked/web/package.json"])
  })

  it("keeps a nested project that its parent does not list as a workspace on its own", async () => {
    const root = await createProject({
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" }, workspaces: ["apps/*"] }),
      "tools/demo/package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" } }),
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--no-install", "--json"], join(root, "tools/demo"), {}, registry(released))

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.root).toBe(join(root, "tools/demo"))
    expect((await readJson<{ dependencies: Record<string, string> }>(root, "package.json")).dependencies["vite-hub"]).toBe("^0.0.4")
  })

  it("reports a project that is already on the target and installs nothing", async () => {
    const root = await createProject({ "package-lock.json": "{}", "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.1.0" } }) })
    const { fetch } = registry(released)
    const spawn = vi.fn(async () => ({ exitCode: 0 }))
    const result = await runSetup(["update"], root, {}, { fetch, spawn })

    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toBe("ViteHub packages already use 0.1.0. Nothing to change.\n")
    expect(spawn).not.toHaveBeenCalled()
  })

  it("fails without a ViteHub package and for a --preview that is not a commit", async () => {
    const root = await createProject({ "package-lock.json": "{}", "package.json": JSON.stringify({ dependencies: { "vite-hub": "workspace:*", "vue": "^3.5.0" } }) })
    const none = await runSetup<{ error: { code: string } }>(["update", "--json"], root, {}, registry(released))
    expect(none.exitCode).toBe(1)
    expect(none.json.error.code).toBe("CLI_UPDATE_NO_PACKAGES")

    const invalid = await runSetup<{ error: { code: string } }>(["update", "--preview", "main", "--json"], root)
    expect(invalid.exitCode).toBe(1)
    expect(invalid.json.error.code).toBe("CLI_R0003")
  })

  it("keeps the new versions and names the install command when the install fails", async () => {
    const root = await createProject({ "package-lock.json": "{}", "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" } }) })
    const spawn = vi.fn(async () => ({ exitCode: 1 }))
    const result = await runSetup<{ error: { code: string, fix: string } }>(["update", "--json"], root, {}, { ...registry(released), spawn })

    expect(result.exitCode).toBe(1)
    expect(result.json.error.code).toBe("CLI_UPDATE_INSTALL_FAILED")
    expect(result.json.error.fix).toContain("then run `npm install`")
    expect((await readJson<{ dependencies: unknown }>(root, "package.json")).dependencies).toEqual({ "vite-hub": "^0.1.0" })
  })

  it("reports a registry that does not answer", async () => {
    const root = await createProject({ "package-lock.json": "{}", "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.0.4" } }) })
    const fetch = vi.fn(async () => new Response("busy", { status: 503 })) as typeof globalThis.fetch
    const result = await runSetup<{ error: { code: string, why: string } }>(["update", "--json"], root, {}, { fetch })

    expect(result.exitCode).toBe(1)
    expect(result.json.error.code).toBe("CLI_UPDATE_REQUEST_FAILED")
    expect(result.json.error.why).toContain("https://registry.npmjs.org/vite-hub/latest failed (503)")
  })
})

describe("update across 0.11", () => {
  const manifest = JSON.stringify({ dependencies: { "vite-hub": "^0.10.0" } })
  const source = [
    'import { checkRateLimit as check } from "vite-hub/rate-limit"',
    'const [error, decision] = await check(event, "api", policy)',
    'if (error?.code === "RATE_LIMIT_R0009") throw error',
    'if (!decision.allowed) deny()',
    'function unrelated(decision) { return decision.allowed }',
    "",
  ].join("\n")
  const latest = { "vite-hub": "0.12.0" }

  it("reports affected lines without evaluating config, installing or writing", async () => {
    const root = await createProject({ "package.json": manifest, "server/api.ts": source, "vite.config.ts": "throw Error('broken')" })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry(latest))
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.loadConfig).not.toHaveBeenCalled()
    expect(result.json.breakingChanges).toMatchObject([
      { path: "server/api.ts", line: 3, fixable: false, message: expect.stringContaining("RATE_LIMIT_UNAVAILABLE") },
      { path: "server/api.ts", line: 4, fixable: false, message: expect.stringContaining("RATE_LIMIT_LIMITED") },
    ])
    const text = await runSetup(["update", "--dry-run"], root, {}, registry(latest))
    for (const change of result.json.breakingChanges) expect(text.stdout).toContain(`${change.path}:${change.line} ${change.message}`)
    expect(await readText(root, "package.json")).toBe(manifest)
    expect(await readText(root, "server/api.ts")).toBe(source)
  })

  it("does not collapse distinct error branches, even with --fix", async () => {
    const original = [
      'import { checkRateLimit as check } from "vite-hub/rate-limit"',
      'async function respond() {',
      'const [error] = await check(event, "api", policy)',
      "const label = 'RATE_LIMIT_R0009'",
      "if (error?.code === 'RATE_LIMIT_R0009') throw error",
      "if (error) { if ('RATE_LIMIT_R0013' === error.code) return cachedResponse }",
      "}",
      "async function shadow(check) { const [error] = await check(event); return error.code === 'RATE_LIMIT_R0009' }",
    ].join("\n")
    const root = await createProject({ "package.json": manifest, "server/api.ts": original })
    const preview = await runSetup<SetupUpdatePlan>(["update", "--fix", "--dry-run", "--json"], root, {}, registry(latest))
    expect(preview.exitCode, preview.stderr).toBe(0)
    expect(await readText(root, "server/api.ts")).toBe(original)
    expect(preview.json.changes.map(change => change.path)).toEqual(["package.json"])
    expect(preview.json.breakingChanges).toMatchObject([
      { fixable: false, message: expect.stringContaining("RATE_LIMIT_R0009") },
      { fixable: false, message: expect.stringContaining("RATE_LIMIT_R0013") },
    ])
    const apply = () => runSetup<SetupUpdatePlan>(["update", "--fix", "--no-install", "--json"], root, {}, registry(latest))
    const result = await apply()
    expect(result.json.changes).toEqual(preview.json.changes)
    expect(await readText(root, "server/api.ts")).toBe(original)
    expect((await apply()).json).toMatchObject({ status: "unchanged", breakingChanges: [], changes: [] })
  })

  it("reports manual work and leaves source alone on an ordinary update", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.10.0", "@vite-hub/rate-limit": "0.10.0" } }),
      "api.ts": source,
      "broken.ts": 'import { checkRateLimit } from "vite-hub/rate-limit"\nconst =',
      "types.ts": 'import type { RateLimitPeekResult } from "@vite-hub/rate-limit"',
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--no-install", "--json"], root, {}, registry({ ...latest, "@vite-hub/rate-limit": "0.12.0" }))
    expect(result.json.breakingChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "broken.ts", fixable: false, message: expect.stringContaining("parse") }),
      expect.objectContaining({ path: "types.ts", fixable: false, message: expect.stringContaining("RateLimitCounter") }),
    ]))
    expect(await readText(root, "api.ts")).toBe(source)
  })

  it.each(["vite-hub", "@vite-hub/rate-limit"])("attributes uses to the crossing dependency: %s", async (crossing) => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: {
        "vite-hub": crossing === "vite-hub" ? "0.10.0" : "0.11.0",
        "@vite-hub/rate-limit": crossing === "@vite-hub/rate-limit" ? "0.10.0" : "0.11.0",
      } }),
      "umbrella.ts": source,
      "scoped.ts": source.replace('"vite-hub/rate-limit"', '"@vite-hub/rate-limit"'),
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry({ ...latest, "@vite-hub/rate-limit": "0.12.0" }))
    const file = crossing === "vite-hub" ? "umbrella.ts" : "scoped.ts"
    expect(result.json.breakingChanges.map(change => change.path)).toEqual([file, file])
  })

  const schedule = 'import { defineSchedule } from "vite-hub/schedule"\ndefineSchedule({ handler() {} })'

  it("scans workspace tests that inherit an npm root dependency, but not apps with newer local dependencies", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ workspaces: ["apps/*"], dependencies: { "vite-hub": "0.10.0" } }),
      "node_modules/vite-hub/package.json": JSON.stringify({ version: "0.10.0" }),
      "apps/inherited/package.json": "{}",
      "apps/inherited/job.test.ts": schedule,
      "apps/local/package.json": JSON.stringify({ dependencies: { "vite-hub": "0.11.0" } }),
      "apps/local/node_modules/vite-hub/package.json": JSON.stringify({ version: "0.11.0" }),
      "apps/local/job.ts": schedule,
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry(latest))
    expect(result.json.breakingChanges).toMatchObject([{ path: "apps/inherited/job.test.ts", line: 2, fixable: false }])
  })

  it.each(["latest", "next"])("uses the installed release for the %s tag", async (tag) => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { "vite-hub": tag } }),
      "node_modules/vite-hub/package.json": JSON.stringify({ version: "0.10.0" }),
      "job.ts": schedule,
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry(latest))
    expect(result.json.breakingChanges).toMatchObject([{ path: "job.ts", line: 2, fixable: false }])
  })

  it("reads default and named Bun catalogs before updating them", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ packageManager: "bun@1.2.0", workspaces: {
        packages: ["apps/*"], catalog: { "vite-hub": "0.10.0" }, catalogs: { old: { "vite-hub": "^0.10.0" } },
      } }),
      "apps/default/package.json": JSON.stringify({ dependencies: { "vite-hub": "catalog:" } }),
      "apps/default/job.ts": schedule,
      "apps/named/package.json": JSON.stringify({ dependencies: { "vite-hub": "catalog:old" } }),
      "apps/named/job.ts": schedule,
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry(latest))
    expect(result.json.breakingChanges.map(change => change.path)).toEqual(["apps/default/job.ts", "apps/named/job.ts"])
    expect(result.json.changes.map(change => change.path)).toEqual(["package.json"])
  })

  it("keeps the checks within packages crossing 0.11, including named catalogs", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ private: true }),
      "pnpm-workspace.yaml": "packages: ['apps/*']\ncatalogs:\n  old:\n    vite-hub: ^0.10.0\n",
      "apps/old/package.json": JSON.stringify({ dependencies: { "vite-hub": "catalog:old" } }),
      "apps/old/index.ts": source,
      "apps/new/package.json": JSON.stringify({ dependencies: { "vite-hub": ">=0.10.0" } }),
      "apps/new/node_modules/vite-hub/package.json": JSON.stringify({ version: "0.11.0" }),
      "apps/new/index.ts": source,
      "apps/mail/package.json": JSON.stringify({ dependencies: { "@vite-hub/email": "0.10.0" } }),
      "apps/mail/index.ts": "const send = (decision) => decision.allowed",
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry({ ...latest, "@vite-hub/email": "0.12.0" }))
    expect(result.json.breakingChanges.map(change => change.path)).toEqual(["apps/old/index.ts", "apps/old/index.ts"])
  })

  it("flags renamed Schedule options and requests review when the options are dynamic", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ dependencies: { "@vite-hub/schedule": "0.10.0" } }),
      "daily.ts": [
        'import { defineSchedule as daily } from "@vite-hub/schedule"',
        "daily({ handler() {} })",
        "daily(options)",
        "daily({ run() {} })",
        "function local(daily) { daily({ handler() {} }) }",
      ].join("\n"),
    })
    const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--fix", "--json"], root, {}, registry({ "@vite-hub/schedule": "0.11.0" }))
    expect(result.json.breakingChanges).toMatchObject([
      { path: "daily.ts", line: 2, message: expect.stringContaining("handler to run"), fixable: false },
      { path: "daily.ts", line: 3, message: expect.stringContaining("Check the options"), fixable: false },
    ])
  })

  it("skips previews and upgrades before the breaking release", async () => {
    const root = await createProject({ "package.json": manifest, "api.ts": source })
    for (const flags of [[], ["--preview", sha]]) {
      const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json", ...flags], root, {}, registry({ "vite-hub": "0.10.1" }))
      expect(result.json.breakingChanges).toEqual([])
    }
  })

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reports unreadable and malformed files without aborting the impact scan", async () => {
    const root = await createProject({
      "package.json": manifest,
      "good.ts": source,
      "malformed.ts": 'import { checkRateLimit } from "vite-hub/rate-limit"\nconst = [',
      "unreadable.ts": source,
    })
    const unreadable = join(root, "unreadable.ts")
    await chmod(unreadable, 0o000)
    try {
      const result = await runSetup<SetupUpdatePlan>(["update", "--dry-run", "--json"], root, {}, registry(latest))

      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.json.breakingChanges).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: "good.ts", line: 3, fixable: false }),
        expect.objectContaining({ path: "malformed.ts", line: 1, fixable: false, message: expect.stringContaining("Could not parse") }),
        expect.objectContaining({ path: "unreadable.ts", line: 1, fixable: false, message: expect.stringContaining("Could not read") }),
      ]))
    }
    finally {
      await chmod(unreadable, 0o644)
    }
  })
})
