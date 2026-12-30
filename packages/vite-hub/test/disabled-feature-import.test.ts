import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createBuilder } from "vite"
import { expect, it, onTestFinished } from "vitest"

import { vitehub } from "../src/index.ts"
import { linkFixtureModules } from "./content-preview-fixture.ts"

async function buildCloudflareApp(options: { kv?: true }) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-disabled-import-"))
  onTestFinished(() => rm(root, { force: true, recursive: true, maxRetries: 3 }))
  await linkFixtureModules(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
  await mkdir(join(root, "server/routes"), { recursive: true })
  await writeFile(join(root, "server/routes/visits.ts"), "import { kv } from 'vite-hub/kv'\nexport default async () => (await kv.get('visits'))[1]\n")
  const builder = await createBuilder({ logLevel: "silent", plugins: [vitehub({ host: "cloudflare", ...options })], root })
  await builder.buildApp()
}

it("fails the build of an app that imports vite-hub/kv without kv: true", async () => {
  await expect(buildCloudflareApp({})).rejects.toThrow("[vitehub] KV is disabled but the application imports \"vite-hub/kv\". Set `kv: true` in `vitehub()`.")
  await expect(buildCloudflareApp({ kv: true })).resolves.toBeUndefined()
}, 300_000)
