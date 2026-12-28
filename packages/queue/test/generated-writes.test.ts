import { readdir, stat, utimes, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, it } from "vitest"

import { queueGeneratedPaths, writeQueueNitroIntegration } from "../src/internal/vite-build.ts"
import { tempDir } from "./support/temp.ts"

const paths = queueGeneratedPaths()

async function modifiedTimes(files: string[]): Promise<number[]> {
  return Promise.all(files.map(async file => (await stat(file)).mtimeMs))
}

it("keeps generated Queue files untouched when their contents do not change", async () => {
  const root = await tempDir("vitehub-queue-generated-writes-")
  const handler = join(root, "welcome.queue.ts")
  await writeFile(handler, "export default { run: async () => undefined }\n")
  const definitions = [{ handler, name: "welcome" }]
  await writeQueueNitroIntegration(root, { driver: "vercel" }, "vercel", true, definitions)
  const consumerDir = resolve(root, paths.vercelConsumerDir)
  const files = [
    resolve(root, ".vitehub/queue.d.ts"),
    resolve(root, ".vitehub/queue/registry.mjs"),
    resolve(root, paths.plugin),
    resolve(root, paths.middleware),
    ...(await readdir(consumerDir)).map(name => resolve(consumerDir, name)),
  ]
  const past = new Date(Date.now() - 60_000)
  await Promise.all(files.map(file => utimes(file, past, past)))
  const before = await modifiedTimes(files)
  await writeFile(resolve(consumerDir, "removed.func.mjs"), "export default {}\n")

  await writeQueueNitroIntegration(root, { driver: "vercel" }, "vercel", true, definitions)

  expect(files).toHaveLength(5)
  expect(await modifiedTimes(files)).toEqual(before)
  expect(await readdir(consumerDir)).not.toContain("removed.func.mjs")
})
