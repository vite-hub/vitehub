import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { assertPackedLockfile, packWorkspacePackages, repoRoot, run } from "./packed-app.ts"
import { tempDir } from "../utils/temp-dir.ts"

describe.skipIf(process.env.VITEHUB_CONSUMER_CONTRACT !== "1")("app from the packed create-vitehub", () => {
  it.for(["vite", "nuxt"])("installs, builds, and bundles a new %s app for Cloudflare", async (framework) => {
    const root = await tempDir(`vitehub-init-${framework}-`)
    const packDir = join(root, "packs")
    const toolDir = join(root, "tool")
    const appDir = join(root, "app")
    await Promise.all([mkdir(packDir), mkdir(toolDir)])
    const specs = await packWorkspacePackages(packDir)
    const { packageManager } = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as { packageManager: string }
    await Promise.all([
      writeFile(join(root, "package.json"), JSON.stringify({ packageManager, private: true })),
      writeFile(join(root, "pnpm-workspace.yaml"), JSON.stringify({ overrides: specs, packages: ["tool", "app"] })),
      writeFile(join(toolDir, "package.json"), JSON.stringify({ dependencies: { "create-vitehub": specs["create-vitehub"] }, private: true })),
    ])
    await run("pnpm", ["install"], toolDir)

    await run(join(toolDir, "node_modules/.bin/create-vitehub"), ["app", "--framework", framework, "--host", "cloudflare", "--features", "kv,blob,database", "--pm", "pnpm", "--yes"], root)
    await assertPackedLockfile(root)

    await run("pnpm", ["run", "build"], appDir)
    const { stdout } = await run(join(repoRoot, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--config", ".output/server/wrangler.json"], appDir)
    for (const binding of ["env.KV", "env.BLOB", "env.DB"]) expect(stdout).toContain(binding)
    expect(stdout).toContain("--dry-run: exiting now.")
  }, 900_000)
})
