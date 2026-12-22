import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, expect, it, vi } from "vitest"

const { traceBuild } = vi.hoisted(() => ({ traceBuild: vi.fn<Awaited<ReturnType<typeof import("../src/build/rolldown.ts").importRolldown>>["rolldown"]>() }))
vi.mock("../src/build/rolldown.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/build/rolldown.ts")>()
  const rolldown = await original.importRolldown()
  traceBuild.mockImplementation(rolldown.rolldown)
  return { ...original, importRolldown: async () => ({ ...rolldown, rolldown: traceBuild }) }
})

import { retainProviderOutputSources } from "../src/build/provider-output-sources.ts"
import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { tempProject } from "./support/temp.ts"

afterEach(() => {
  traceBuild.mockClear()
})

it("does not schedule another trace for static modules already read by the host variants", async () => {
  const root = await tempProject("vitehub-provider-trace-", {
    "package.json": '{"type":"module"}',
    "server/entry.ts": 'export { value } from "./dependency.ts"\n',
    "server/dependency.ts": 'export const value = "retained"\n',
  })
  const entry = join(root, "server", "entry.ts")
  const dependency = join(root, "server", "dependency.ts")

  const retained = await retainProviderOutputSources({
    artifactDir: join(root, ".vitehub", "sources"),
    paths: [entry],
    roots: [root],
  })

  await expect(readFile(retained.resolve(dependency), "utf8")).resolves.toContain('"retained"')
  expect(traceBuild).toHaveBeenCalled()
  for (const [options] of traceBuild.mock.calls) expect(options.input).toEqual([entry])
})

it("retains dependencies recovered by retracing a shared module after a host variant fails", async () => {
  const root = await tempProject("vitehub-provider-trace-retry-", {
    ".git": "fixture boundary\n",
    "package.json": '{"type":"module"}',
    "server/entry.ts": 'export { value } from "./shared.ts"; export { host } from "./platform"\n',
    "server/shared.ts": 'export { value } from "./lib"\n',
    "server/platform/package.json": '{"main":"./node.ts","module":"./node.ts","type":"module"}',
    "server/platform/node.ts": 'export const host = "node"\n',
    "server/lib/package.json": '{"main":"./node.ts","module":"./index.ts","type":"module"}',
    "server/lib/node.ts": 'export const value = "node"\n',
    "server/lib/index.ts": 'export { value } from "../../dist/worker-value"\n',
    "dist/worker-value.ts": 'export const value = "worker"\n',
  })
  const entry = join(root, "server", "entry.ts")
  const target = join(root, "dist", "worker-value.ts")

  const retained = await retainProviderOutputSources({
    artifactDir: join(root, ".vitehub", "sources"),
    paths: [entry],
    roots: [root],
  })
  await expect(readFile(retained.resolve(target), "utf8")).resolves.toContain('"worker"')
  const output = join(root, ".vitehub", "output.mjs")
  await bundleEsmEntry(retained.resolve(entry), output, {
    conditions: ["workerd", "worker", "browser", "default"],
    platform: "neutral",
    rootDir: retained.resolve(root),
  })
  await expect(import(pathToFileURL(output).href)).resolves.toMatchObject({ host: "node", value: "worker" })
})

it.each([
  'import Worker from "../dist/shared.ts?worker"; export { Worker }',
  'const target = "../dist/shared.ts"; export const load = () => import(target)',
])("retraces modules absent from some successful host variants: %s", async (request) => {
  const root = await tempProject("vitehub-provider-trace-variant-", {
    ".git": "fixture boundary\n",
    "package.json": '{"type":"module"}',
    "server/entry.ts": `export { value } from "./platform"; ${request}\n`,
    "server/platform/package.json": '{"main":"../../dist/shared.ts","module":"./index.ts","type":"module"}',
    "server/platform/index.ts": 'export const value = "fallback"\n',
    "dist/shared.ts": 'export { value } from "./lib"\n',
    "dist/lib/package.json": '{"main":"./node.ts","module":"./index.ts","type":"module"}',
    "dist/lib/node.ts": 'export const value = "node"\n',
    "dist/lib/index.ts": 'export { value } from "../worker-value"\n',
    "dist/worker-value.ts": 'export const value = "worker"\n',
  })
  const entry = join(root, "server", "entry.ts")
  const worker = join(root, "dist", "shared.ts")
  const target = join(root, "dist", "worker-value.ts")

  const retained = await retainProviderOutputSources({ artifactDir: join(root, ".vitehub", "sources"), paths: [entry], roots: [root] })
  await expect(readFile(retained.resolve(target), "utf8")).resolves.toContain('"worker"')
  const output = join(root, ".vitehub", "worker.mjs")
  await bundleEsmEntry(retained.resolve(worker), output, {
    conditions: ["workerd", "worker", "browser", "default"],
    platform: "neutral",
    rootDir: retained.resolve(root),
  })
  await expect(import(pathToFileURL(output).href)).resolves.toMatchObject({ value: "worker" })
})
