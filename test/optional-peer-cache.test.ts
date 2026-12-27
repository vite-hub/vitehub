import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { expect, it, onTestFinished } from "vitest"

const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs")
const shared = pathToFileURL(resolve(import.meta.dirname, "../vitest.shared.ts")).href
const runNode = promisify(execFile)

it("loads an optional peer that was built after a run cached its importer without it", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-optional-peer-cache-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const peer = join(root, "node_modules/peer")
  await mkdir(peer, { recursive: true })
  await mkdir(join(root, "test"))
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "app", type: "module", peerDependencies: { peer: "*" }, peerDependenciesMeta: { peer: { optional: true } } }))
  await writeFile(join(peer, "package.json"), JSON.stringify({ name: "peer", type: "module", exports: { "./vite": "./dist/vite.js" } }))
  await writeFile(join(root, "vitest.config.mjs"), `import { recheckOptionalPeers } from ${JSON.stringify(shared)}\nexport default { plugins: [recheckOptionalPeers()], test: { globals: true, fsModuleCache: true, fsModuleCachePath: "node_modules/.vitest-cache", server: { deps: { inline: ["peer"] } } } }\n`)
  await writeFile(join(root, "test/owner.test.js"), `import { value } from "peer/vite"\nit("loads the peer", () => expect(value).toBe(1))\n`)
  const run = () => runNode(process.execPath, [vitest, "run", "--root", root], { cwd: root, env: { ...process.env, VITEST_FS_MODULE_CACHE: "" } })

  await expect(run()).rejects.toMatchObject({ stderr: expect.stringContaining(`Could not resolve "peer/vite"`) })
  await mkdir(join(peer, "dist"))
  await writeFile(join(peer, "dist/vite.js"), "export const value = 1\n")
  const { stdout } = await run()
  expect(stdout).toContain("1 passed")
}, 120_000)
