import { readdir, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { codemods, formatMigrationReport, runCodemod, runMigration } from "../src/index.ts"
import { checkEditPath } from "../src/runner.ts"
import { scratchFolder } from "../src/migrate.ts"
import { nuxtSafeRuntimeConfig } from "../src/nuxt-safe-runtime-config/index.ts"
import { cli } from "./support/codemod.ts"
import { copyFixture as copy, createApp, readText, scratchDir, writeFiles } from "./support/temp.ts"

const copyFixture = (name: string, _target?: string) => copy(name)
const app = (_name: string, files: Record<string, string>) => createApp(files)

describe("migrate", () => {
  it.each([
    ["blob", "vite.config.ts", 'import { hubBlob } from "vite-hub/blob/vite"\nexport default [hubBlob({ stores: { default: { downloadTimeoutMs: Number(process.env.DOWNLOAD_TIMEOUT) } } })]\n', "duration is a string"],
    ["auth", "server/caller.ts", 'import { requireCaller } from "vite-hub/auth/server"\nexport async function read(event: Event, checkCaller: unknown) {\n  const [error] = await requireCaller(event)\n  return [error, checkCaller]\n}\n', "change it by hand"],
  ])("reports manual-only %s work in the default migration", async (name, path, source, message) => {
    const cwd = await app(`manual-primitives-${name}`, {
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "latest" } }),
      [path]: source,
    })
    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.edits).toEqual([])
    expect(migration.steps.find(step => step.codemod.name === "primitives")?.result?.followUps).toEqual([
      expect.objectContaining({ file: path, message: expect.stringContaining(message) }),
    ])
  })

  it("reports installed NuxtHub dependents through the scratch migration", async () => {
    const cwd = await app("installed-nuxthub-dependent", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'] })\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "0.10.0", "uses-hub": "1.0.0" } }),
      "node_modules/uses-hub/package.json": JSON.stringify({ peerDependencies: { "@nuxthub/core": "*" } }),
    })
    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.steps[0]?.error).toBeUndefined()
    expect(migration.steps[0]?.result?.followUps).toContainEqual(expect.objectContaining({
      file: "package.json",
      message: expect.stringContaining("uses-hub needs @nuxthub/core"),
    }))
  })

  it("reports hooks in CommonJS app and layer configs", async () => {
    const cwd = await app("commonjs-nuxthub-hooks", {
      "nuxt.config.cjs": "export default { modules: ['@nuxthub/core'], hooks: { 'hub:db:schema:extend': () => {} } }\n",
      "layers/base/nuxt.config.cjs": "export default { hooks: { 'hub:db:migrations:dirs': () => {} } }\n",
    })
    const result = await runCodemod("nuxthub", { cwd, dryRun: true })
    expect(result.result.followUps).toContainEqual(expect.objectContaining({ file: "nuxt.config.cjs", line: 1, message: expect.stringContaining("hub:db:schema:extend") }))
    expect(result.result.followUps).toContainEqual(expect.objectContaining({ file: "layers/base/nuxt.config.cjs", line: 1, message: expect.stringContaining("hub:db:migrations:dirs") }))
  })

  it("detects nuxt-safe-runtime-config and writes what the codemod writes alone", async () => {
    const wizard = await copyFixture("env-schema", "wizard")
    const single = await copyFixture("env-schema", "single")
    const migration = await runMigration({ cwd: wizard })
    const run = await runCodemod("nuxt-safe-runtime-config", { cwd: single })
    expect(migration.steps.map(step => [step.codemod.name, step.detection.reason, step.error])).toEqual([
      ["nuxt-safe-runtime-config", "nuxt.config.ts lists nuxt-safe-runtime-config in modules", undefined],
    ])
    expect(migration.edits.map(edit => edit.path).sort()).toEqual(run.result.edits.map(edit => edit.path).sort())
    for (const edit of run.result.edits) expect(await readText(wizard, edit.path)).toBe(edit.after)
    expect(migration.steps[0]?.result?.followUps).toEqual(run.result.followUps)
    expect((await readdir(wizard)).filter(entry => entry.startsWith(scratchFolder))).toEqual([])
  })

  const catalogWorkspace = "catalog:\n  vite-hub: ^0.5.1\ncatalogs:\n  tools:\n    vite-hub: npm:vite-hub@>=0.5.1 <1\n  old:\n    vite-hub: ^0.4.0\n"

  it.each([
    ["0.4.1", undefined],
    ["^0.5.0", undefined],
    ["^0.4.0", undefined],
    ["npm:vite-hub@^0.4.0", undefined],
    ["catalog:old", catalogWorkspace],
  ])("leaves an envSchema app unchanged with vite-hub %s", async (range, workspace) => {
    const cwd = await copyFixture("env-schema", `env-schema-incompatible-${range.replace(/\W/g, "_")}`)
    const manifest = JSON.stringify({ dependencies: { "nuxt-safe-runtime-config": "^1.0.0", "vite-hub": range } })
    await writeFile(join(cwd, "package.json"), manifest)
    if (workspace) await writeFile(join(cwd, "pnpm-workspace.yaml"), workspace)
    const config = await readText(cwd, "nuxt.config.ts")
    await expect(runCodemod("nuxt-safe-runtime-config", { cwd })).rejects.toThrow("vite-hub/env/vite")
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    expect(await readText(cwd, "package.json")).toBe(manifest)
  })

  it.each([
    ["catalog:", false],
    ["catalog:default", false],
    ["catalog:tools", false],
    ["npm:vite-hub@^0.5.1", false],
    ["catalog:missing", true],
    ["workspace:*", true],
    ["workspace:^0.5.1", true],
    ["link:../vite-hub", true],
    ["file:../vite-hub.tgz", true],
    ["https://pkg.pr.new/vite-hub@5bd5f98", true],
    ["latest", true],
  ])("keeps vite-hub %s when migrating envSchema", async (range, followUp) => {
    const cwd = await copyFixture("env-schema", `env-schema-readable-${range.replace(/\W/g, "_")}`)
    await writeFile(join(cwd, "package.json"), JSON.stringify({ dependencies: { "nuxt-safe-runtime-config": "^1.0.0", "vite-hub": range } }))
    await writeFile(join(cwd, "pnpm-workspace.yaml"), catalogWorkspace)
    const { result } = await runCodemod("nuxt-safe-runtime-config", { cwd })
    expect(await readText(cwd, "nuxt.config.ts")).toContain("vite-hub/env/vite")
    expect(JSON.parse(await readText(cwd, "package.json"))).toEqual({ dependencies: { "vite-hub": range } })
    const versionFollowUps = result.followUps.filter(entry => entry.file === "package.json" && entry.message.includes("vite-hub/env/vite needs vite-hub >=0.5.1 <1"))
    expect(versionFollowUps).toHaveLength(followUp ? 1 : 0)
  })

  it("keeps a compatible vite-hub pin when migrating envSchema", async () => {
    const cwd = await copyFixture("env-schema", "env-schema-compatible")
    await writeFile(join(cwd, "package.json"), JSON.stringify({
      dependencies: { "nuxt-safe-runtime-config": "^1.0.0" },
      devDependencies: { "vite-hub": "0.5.1" },
    }))
    await runCodemod("nuxt-safe-runtime-config", { cwd })
    expect(await readText(cwd, "nuxt.config.ts")).toContain("vite-hub/env/vite")
    expect(JSON.parse(await readText(cwd, "package.json"))).toEqual({
      dependencies: {},
      devDependencies: { "vite-hub": "0.5.1" },
    })
  })

  it("writes nothing in a dry run and prints the combined diff", async () => {
    const directory = await copyFixture("valibot-schema", "dry-run")
    const before = await readText(directory, "nuxt.config.ts")
    const result = await cli([directory, "--dry-run"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("--- a/nuxt.config.ts\n+++ b/nuxt.config.ts")
    expect(result.stdout).toContain("1 codemod applies to")
    expect(result.stdout).toContain("Dry run: no files were written.")
    expect(result.stdout).toMatch(/Manual follow-ups \(\d+\):\n {2}1\. \[nuxt-safe-runtime-config\] /)
    expect(await readText(directory, "nuxt.config.ts")).toBe(before)
    expect((await readdir(directory)).filter(entry => entry.startsWith(scratchFolder))).toEqual([])
  })

  it.each([false, true])("preserves an existing scratch directory (supported module: %s)", async (supported) => {
    const directory = await app(`existing-scratch-${supported}`, {
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['${supported ? "nuxt-safe-runtime-config" : "@nuxt/ui"}'] })\n`,
      [`${scratchFolder}/keep.txt`]: "user data\n",
    })
    const migration = await runMigration({ cwd: directory })
    expect(await readText(directory, join(scratchFolder, "keep.txt"))).toBe("user data\n")
    expect(migration.steps).toHaveLength(supported ? 1 : 0)
    expect((await readdir(directory)).filter(entry => entry.startsWith(scratchFolder))).toEqual([scratchFolder])
  })

  it("does not write through a symlinked config during a dry run", async () => {
    const code = "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'] })\n"
    const target = await app("linked-config-target", { "config.ts": code })
    const directory = await app("linked-config", { "package.json": "{}\n" })
    await symlink(join(target, "config.ts"), join(directory, "nuxt.config.ts"))
    const migration = await runMigration({ cwd: directory, dryRun: true })
    expect(await readText(target, "config.ts")).toBe(code)
    expect(migration.steps[0]?.error).toContain("symbolic link")
    expect(migration.edits).toEqual([])
  })

  it("does not write through a symlinked config when it runs one codemod", async () => {
    const code = "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'] })\n"
    const target = await app("linked-config-single-target", { "config.ts": code })
    const directory = await app("linked-config-single", { "package.json": "{}\n" })
    await symlink(join(target, "config.ts"), join(directory, "nuxt.config.ts"))
    const name = nuxtSafeRuntimeConfig.name
    await expect(runCodemod(name, { cwd: directory, dryRun: true })).rejects.toThrow("symbolic link")
    await expect(runCodemod(name, { cwd: directory })).rejects.toThrow("symbolic link")
    expect(await readText(target, "config.ts")).toBe(code)
  })

  it("does not write through a symlinked parent directory during a dry run", async () => {
    const directory = await copyFixture("env-schema", "linked-directory")
    const code = "export const secret = useSafeRuntimeConfig().apiSecret\n"
    const target = await app("linked-directory-target", { "api/secret.get.ts": code })
    const config = await readText(directory, "nuxt.config.ts")
    await rm(join(directory, "server"), { recursive: true })
    await symlink(target, join(directory, "server"), "dir")
    const migration = await runMigration({ cwd: directory, dryRun: true })
    expect(await readText(target, "api/secret.get.ts")).toBe(code)
    expect(await readText(directory, "nuxt.config.ts")).toBe(config)
    expect(migration.steps[0]?.error).toContain("symbolic link")
    expect(migration.edits).toEqual([])
  })

  it("rejects symlinked leaf files and nested symlinked directories even with a warm checkedDirs cache", async () => {
    const target = await app("checked-dirs-target", { "secret.ts": "export const a = 1\n", "nested.ts": "export const b = 2\n" })
    const directory = await app("checked-dirs-app", { "server/api/ok.ts": "export const ok = true\n" })
    await symlink(join(target, "secret.ts"), join(directory, "server/api/linked.ts"))
    await symlink(target, join(directory, "server/linked-dir"), "dir")

    const checkedDirs = new Set<string>()
    await expect(checkEditPath(directory, "server/api/ok.ts", checkedDirs)).resolves.toBeUndefined()
    expect(checkedDirs.has(join(directory, "server"))).toBe(true)
    expect(checkedDirs.has(join(directory, "server/api"))).toBe(true)
    expect(checkedDirs.has(join(directory, "server/api/ok.ts"))).toBe(false)

    await expect(checkEditPath(directory, "server/api/linked.ts", checkedDirs)).rejects.toThrow("symbolic link")
    await expect(checkEditPath(directory, "server/linked-dir/nested.ts", checkedDirs)).rejects.toThrow("symbolic link")
    expect(checkedDirs.has(join(directory, "server/linked-dir"))).toBe(false)
  })

  it("reports an app without supported modules and changes nothing", async () => {
    const directory = await app("none", { "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxt/ui'] })\n" })
    const migration = await runMigration({ cwd: directory })
    expect(migration.steps).toEqual([])
    expect(formatMigrationReport(migration)).toContain(`Nothing to migrate in ${directory}. No codemod applies.\nChecked: ${codemods.map(codemod => codemod.name).join(", ")}.`)
  })

  it("reports a plain Node app with nothing to migrate and exits with 0", async () => {
    const files = { "package.json": '{"dependencies":{"vue":"^3.5.0"}}\n', "src/index.ts": "export const a = 1\n" }
    const directory = await app("plain-current", files)
    const result = await cli([directory])
    expect(result).toMatchObject({ code: 0, stderr: "" })
    expect(result.stdout).toContain(`Nothing to migrate in ${directory}.`)
    expect((await readdir(directory)).sort()).toEqual(["package.json", "src"])
  })

  it.each([
    ["empty directory", {}, "Cannot find package.json or nuxt.config in"],
    ["invalid config", { "nuxt.config.ts": "export default defineNuxtConfig({" }, "Cannot parse nuxt.config.ts"],
    ["invalid config with a provider comment", { "nuxt.config.ts": "export default defineNuxtConfig({\n  // provider\n" }, "Cannot parse nuxt.config.ts"],
  ])("rejects %s without supported modules", async (name, files, message) => {
    const directory = await app(name, files)
    const result = await cli([directory])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(message)
    expect(result.stdout).toBe("")
    expect((await readdir(directory)).sort()).toEqual(Object.keys(files).sort())
  })

  it("explains a codemod that cannot migrate, writes nothing for it, and exits with 1", async () => {
    const directory = await app("fails", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { envSchema: '.env.example' } })\n",
    })
    const result = await cli([directory])
    expect(result.code).toBe(1)
    expect(result.stdout).toContain("migrated 0, could not migrate 1.")
    expect(result.stdout).toContain("nuxt-safe-runtime-config (nuxt.config.ts lists nuxt-safe-runtime-config in modules)\n  Not migrated: Cannot find the envSchema file .env.example.")
    expect(result.stdout).toContain("Files changed (0):\n  none")
    expect(result.stdout).not.toContain(scratchFolder)
  })

  it("shows project paths, not the scratch copy, in messages", async () => {
    const directory = await app("paths", {
      "nuxt.config.ts": "import missing from 'not-installed-anywhere'\nexport default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { $schema: missing } })\n",
    })
    const migration = await runMigration({ cwd: directory, dryRun: true })
    expect(migration.steps[0]?.error).toContain(`Cannot load ${join(directory, "nuxt.config.ts")} to read the $schema`)
    expect(migration.steps[0]?.error).not.toContain(scratchFolder)
  })

  it.each([
    ["external", "extends: ['../layers/shared'],"],
    ["absolute", ""],
    ["tuple", "extends: [['../layers/shared', {}]],"],
    ["dynamic", "extends: activeLayers,"],
    ["package", "extends: ['@example/nuxt-layer'],"],
    ["remote", "extends: ['github:example/nuxt-layer'],"],
    ["local", "extends: ['./layers/base'],"],
    ["automatic", ""],
    ["spread", "...{ extends: ['../layers/shared'] },"],
  ])("keeps a schema-free module with %s layers", async (name, extendsOption) => {
    const root = await scratchDir("schema-free-layer-")
    const effectiveExtends = name === "absolute" ? `extends: [${JSON.stringify(join(root, "layers/shared"))}],` : extendsOption
    const files = {
      "app/nuxt.config.ts": `const activeLayers = ['../layers/shared']\nexport default defineNuxtConfig({ ${effectiveExtends} modules: ['nuxt-safe-runtime-config'] })\n`,
      "app/package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}\n',
      ...(name === "automatic" || name === "local" ? { "app/layers/base/nuxt.config.ts": "export default defineNuxtConfig({ extends: ['../../../layers/shared'] })\n" } : {}),
      "layers/shared/nuxt.config.ts": "export default defineNuxtConfig({})\n",
      "layers/shared/composables/config.ts": "export const config = () => useSafeRuntimeConfig()\n",
    }
    await writeFiles(root, files)
    const directory = join(root, "app")
    for (const args of [[directory], ["nuxt-safe-runtime-config", directory]]) {
      const result = await cli(args)
      expect(result.code).toBe(1)
      expect(result.stdout + result.stderr).toContain("cannot verify inherited schemas or useSafeRuntimeConfig() calls")
      for (const [file, content] of Object.entries(files)) expect(await readText(root, file)).toBe(content)
    }
  })

  it("removes a schema-free module when extends is empty", async () => {
    const directory = await app("schema-free-empty-extends", {
      "nuxt.config.ts": "export default defineNuxtConfig({ extends: [], modules: ['nuxt-safe-runtime-config'] })\n",
      "package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}\n',
    })
    const result = await cli([directory])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("removed nuxt-safe-runtime-config")
    expect(await readText(directory, "nuxt.config.ts")).not.toContain("nuxt-safe-runtime-config")
    expect(JSON.parse(await readText(directory, "package.json"))).toEqual({ dependencies: {} })
  })

  it("still runs detectAfterEdits codemods when a single earlier codemod triggers them", async () => {
    const directory = await app("single-then-after-edits", {
      "package.json": '{"dependencies":{"nuxt":"^4.7.0","@nuxthub/core":"^0.10.0"}}\n',
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: true } })\n",
      "server/api/ping.ts": "export default defineEventHandler(async () => await useQueue().send('k'))\n",
      "public/big.bin": "not-copied-asset\n",
    })
    const migration = await runMigration({ cwd: directory, dryRun: true })
    expect(migration.steps.map(step => step.codemod.name)).toContain("nuxthub")
    expect(migration.steps.map(step => step.codemod.name)).toContain("nuxt-server-imports")
    expect((await readdir(directory)).filter(entry => entry.startsWith(scratchFolder))).toEqual([])
  })
})
