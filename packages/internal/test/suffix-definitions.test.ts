import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { createModuleSuffixDefinitionSource, discoverDaemons, findDefinitionActivations } from "../src/build/suffix-definitions.ts"
import { discoverDefinitions, normalizeSuffixDefinitionName } from "../src/definition-catalog.ts"
import { featureDiscovery } from "../src/features.ts"
import { tempDir, tempProject } from "./support/temp.ts"

const jobPattern = /\.job\.(?:c|m)?[jt]s$/i

function discoverJobs(root: string): string[] {
  return discoverDefinitions("job", [
    createModuleSuffixDefinitionSource("vite-suffix", [root], jobPattern, (scanRoot, file) => {
      const name = normalizeSuffixDefinitionName(scanRoot, file, jobPattern, { stripPrefix: "src/" })
      return name.startsWith("server/") ? undefined : name
    }),
  ]).map(definition => definition.name)
}

describe("module suffix sources", () => {
  it.each([
    ["a route action", "export async function action() {\n  return Response.json({ default: 1 })\n}\n"],
    ["a default import exported under a name", "export { default as loader } from \"./loader\"\n"],
    ["named constants", "export const loader = () => null\nexport const meta = {}\n"],
  ])("leaves a module with %s to its framework", async (_case, source) => {
    const root = await tempProject("vitehub-suffix-route-", { "app/routes/jobs.job.ts": source, "src/welcome.job.ts": "export default {}\n" })
    expect(discoverJobs(root)).toEqual(["welcome"])
  })

  it.each([
    ["a default export after a comment", "export /* job */ default defineJob({})\n"],
    ["a default export next to named exports", "export const retries = 3\nexport default {}\n"],
    ["a default export from another module", "export { default } from \"./shared\"\n"],
    ["a local exported as default", "const job = {}\nexport { job as default }\n"],
    ["CommonJS exports", "module.exports = {}\n"],
    ["no exports", ""],
    ["a type export only", "export type Job = { name: string }\n"],
    ["a re-export of every name", "export * from \"./shared\"\n"],
    ["a syntax error", "export const action = ; }}}\n"],
  ])("keeps a module with %s", async (_case, source) => {
    const root = await tempProject("vitehub-suffix-keep-", { "src/welcome.job.ts": source })
    expect(discoverJobs(root)).toEqual(["welcome"])
  })
})

describe("discoverDaemons", () => {
  it("leaves a route file that ends in .daemon.ts to its framework", async () => {
    const root = await tempProject("vitehub-daemon-route-", {
      "app/routes/status.daemon.ts": "export async function loader() {\n  return null\n}\n",
      "src/poller.daemon.ts": "export default {}\n",
    })
    expect(discoverDaemons({ rootDir: root }).map(daemon => daemon.name)).toEqual(["poller"])
    expect(findDefinitionActivations(featureDiscovery("daemon"), root, ["server"])).toEqual([join(root, "src/poller.daemon.ts")])
  })
})

describe("findDefinitionActivations", () => {
  it("keeps a JavaScript Daemon with a TypeScript syntax error", async () => {
    const file = "src/poller.daemon.js"
    const root = await tempProject("vitehub-daemon-syntax-", { [file]: "export const loader: number = 1" })
    expect(findDefinitionActivations(featureDiscovery("daemon"), root, ["server"])).toEqual([join(root, file)])
  })

  it("reports both Daemon candidates while the build reader rejects their duplicate name", async () => {
    const root = await tempProject("vitehub-activations-", {
      "server/daemons/poller.ts": "export default {}\n",
      "src/poller.daemon.ts": "export default {}\n",
    })
    const files = [join(root, "server/daemons/poller.ts"), join(root, "src/poller.daemon.ts")]
    expect(findDefinitionActivations(featureDiscovery("daemon"), root, ["server"])).toEqual(files)
    expect(() => discoverDaemons({ rootDir: root })).toThrow(/Duplicate daemon name "poller"/)
  })

  it.each([
    ["daemon", "src/poller.daemon.ts", ["src/poller.daemon.ts"]],
    ["daemon", "server/daemons/poller.ts", ["server/daemons/poller.ts"]],
    ["daemon", "src/poller.daemon.test.ts", []],
    ["forms", "server/forms/contact.ts", ["server/forms"]],
    ["forms", "server/forms/contact.cts", []],
    ["forms", "server/forms/contact.test.ts", []],
    ["forms", "server/forms/nested/contact.ts", []],
    ["sync", "server/sync/todos.mjs", ["server/sync"]],
    ["sync", "server/sync/todos.d.ts", []],
    ["webhooks", "server/webhooks/stripe.js", ["server/webhooks"]],
    ["webhooks", "server/webhooks/nested/stripe.ts", []],
    ["comments", "server/comments.mts", ["server/comments.mts"]],
    ["comments", "server/comments.cts", []],
    ["queue", "server/queues/nested/welcome.ts", ["server/queues"]],
    ["database", "server/databases/default/seed.ts", []],
  ] as const)("finds the %s activation of %s as the owner does", async (id, file, expected) => {
    const root = await tempProject("vitehub-activations-", { [file]: "export default {}\n" })
    expect(findDefinitionActivations(featureDiscovery(id), root, ["server"]).map(path => path.slice(root.length + 1))).toEqual(expected)
  })

  it("finds nothing in empty Forms, Sync, and Webhooks folders", async () => {
    const root = await tempDir("vitehub-activations-")
    for (const folder of ["forms", "sync", "webhooks"]) await mkdir(join(root, "server", folder), { recursive: true })
    for (const id of ["forms", "sync", "webhooks"] as const) expect(findDefinitionActivations(featureDiscovery(id), root, ["server"])).toEqual([])
  })
})
