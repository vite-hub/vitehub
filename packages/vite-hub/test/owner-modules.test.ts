import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { beforeEach, expect, it, vi } from "vitest"
import { resolveConfig } from "vite"

import { commentsOffPlugin, createLazyOwnerModules, optionalOwnerEntriesPlugin, optionalOwnerImportsPlugin } from "../src/internal/owner-modules.ts"
import { assertFeaturePackages } from "../src/internal/optional-owners.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

vi.mock("../src/internal/optional-owners.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../src/internal/optional-owners.ts")>(),
  assertFeaturePackages: vi.fn(),
  importOptionalOwner: vi.fn(),
}))

beforeEach(() => vi.mocked(assertFeaturePackages).mockClear())

it.each(["cts", "cjs"])("checks Content and all default store owners through a relative re-export in content.%s", async (extension) => {
  const root = await tempDir("vitehub-optional-cms-")
  await mkdir(join(root, "server"))
  await writeFile(join(root, `server/content.${extension}`), 'export { entry as default } from "./bridge"\n')
  await writeFile(join(root, "server/bridge.ts"), 'export { definition as entry } from "./definition"\n')
  await writeFile(join(root, "server/definition.ts"), 'import { defineContent as content } from "vite-hub/content"\nexport const definition = content({ collections: {}, workspace: undefined } satisfies object)\n')
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["content", "cms", "database", "workspace"], {}, false)
})

it.each([
  ["collections with their own workspace", "defineContent({ collections: {}, workspace: \"site\" })"],
  ["a spread followed by an explicit Workspace", "defineContent({ ...shared, workspace: 'site' })"],
  ["no collections", "defineContent({})"],
])("checks only Content for %s", async (_name, call) => {
  const root = await tempDir("vitehub-optional-store-")
  await mkdir(join(root, "server"))
  await writeFile(join(root, "server/content.ts"), `import { defineContent } from "vite-hub/content"\nconst shared = {}\ndefineContent({ collections: {} })\nexport default ${call}\n`)
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["content"], {}, false)
})

it("reports an ambiguous Content store without the CMS owner", async () => {
  const root = await tempDir("vitehub-optional-store-")
  await mkdir(join(root, "server"))
  await writeFile(join(root, "server/content.ts"), 'import { defineContent } from "vite-hub/content"\nconst shared = {}\nexport default defineContent({ collections: {}, ...shared })\n')
  await expect(resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build"))
    .rejects.toMatchObject({ code: "VITE_HUB_CONTENT_STORE_AMBIGUOUS" })
})

it("includes Database in the first Comments package check", async () => {
  const root = await tempDir("vitehub-optional-comments-")
  await mkdir(join(root, "server"))
  await writeFile(join(root, "server/comments.ts"), "export const comments = {}\n")
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["comments", "database"], {}, false)
})

it.each([undefined, false])("checks Forms with database: %s", async (database) => {
  const root = await tempDir("vitehub-optional-forms-")
  await mkdir(join(root, "server/forms"), { recursive: true })
  await writeFile(join(root, "server/forms/contact.ts"), "export default {}\n")
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin({ database })] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(database === false ? ["forms"] : ["forms", "database"], {}, false)
})

it.each([undefined, false])("checks Sync and the Database with database: %s", async (database) => {
  const root = await tempDir("vitehub-optional-sync-")
  await mkdir(join(root, "server/sync"), { recursive: true })
  await writeFile(join(root, "server/sync/todos.ts"), "export default {}\n")
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin({ database })] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["sync", "database"], {}, false)
})

it("checks Sync and Webhooks together with their Database owner", async () => {
  const root = await tempDir("vitehub-optional-sync-webhooks-")
  await mkdir(join(root, "server/sync"), { recursive: true })
  await mkdir(join(root, "server/webhooks"), { recursive: true })
  await writeFile(join(root, "server/sync/todos.ts"), "export default {}\n")
  await writeFile(join(root, "server/webhooks/stripe.mjs"), "export default {}\n")
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["sync", "database", "webhooks"], {}, false)
})

it("checks no package for folders and files that the Forms, Sync, Webhooks, and Comments owners ignore", async () => {
  const root = await tempDir("vitehub-optional-ignored-")
  await mkdir(join(root, "server/forms/nested"), { recursive: true })
  await mkdir(join(root, "server/sync"), { recursive: true })
  await mkdir(join(root, "server/webhooks"), { recursive: true })
  await writeFile(join(root, "server/forms/nested/contact.ts"), "export default {}\n")
  await writeFile(join(root, "server/forms/contact.cts"), "export default {}\n")
  await writeFile(join(root, "server/sync/todos.test.ts"), "export default {}\n")
  await writeFile(join(root, "server/webhooks/stripe.d.ts"), "export {}\n")
  await writeFile(join(root, "server/comments.cjs"), "export default {}\n")
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin(), commentsOffPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith([], {}, false)
})

it("checks the Database owner of event listeners", async () => {
  const root = await tempDir("vitehub-optional-events-")
  await mkdir(join(root, "server/events"), { recursive: true })
  await resolveConfig({ configFile: false, root, plugins: [optionalOwnerEntriesPlugin()] }, "build")
  expect(assertFeaturePackages).toHaveBeenLastCalledWith(["database"], {}, false)
})

it("checks the owner package of each vite-hub facade that the app imports", () => {
  const { resolveId } = optionalOwnerImportsPlugin()
  if (!resolveId || typeof resolveId !== "object" || !(resolveId.filter?.id instanceof RegExp)) throw new TypeError("Expected a filtered resolver")
  const { filter, handler } = resolveId
  const resolve = (source: string) => {
    if (filter.id instanceof RegExp && filter.id.test(source)) Reflect.apply(handler, {}, [source, undefined, {}])
  }
  for (const [source, feature] of [
    ["vite-hub/ui", "ui"],
    ["vite-hub/ui/headless", "ui"],
    ["vite-hub/ui/styles.css", "ui"],
    ["vite-hub/ui/styles/core.css", "ui"],
    ["vite-hub/ui/styles/review.css", "ui"],
    ["vite-hub/ui/styles/comments.css", "ui"],
    ["vite-hub/ui/styles/chat.css", "ui"],
    ["vite-hub/ui/styles/workspace.css", "ui"],
    ["vite-hub/presets/babysitter/server", "presets"],
    ["vite-hub/shell", "shell"],
    ["vite-hub/shell/workspace", "shell"],
    ["vite-hub/forge", "forge"],
    ["vite-hub/events", "database"],
    ["vite-hub/console/ui", "console ui"],
    ["vite-hub/blob", "blob"],
    ["vite-hub/blob/vue", "blob"],
    ["vite-hub/analytics", "analytics"],
    ["vite-hub/analytics/client", "analytics"],
    ["vite-hub/browser", "browser"],
    ["vite-hub/channels", "channels"],
    ["vite-hub/compress", "compress"],
    ["vite-hub/compress/url", "compress"],
    ["vite-hub/compress/vue", "compress"],
    ["vite-hub/connections/google", "connections"],
    ["vite-hub/choices/vue", "choices"],
    ["vite-hub/device", "device"],
    ["vite-hub/device/vue", "device"],
    ["vite-hub/email", "email"],
    ["vite-hub/gateways/ai-sdk", "gateways"],
    ["vite-hub/kv", "kv"],
    ["vite-hub/markdown-template", "markdown-template"],
    ["/app/server/emails/welcome.template.md", "markdown-template"],
    ["vite-hub/web-push", "webPush"],
    ["vite-hub/web-push/client", "webPush"],
    ["vite-hub/queue", "queue"],
    ["vite-hub/rate-limit", "rateLimit"],
    ["vite-hub/sandbox/task", "sandbox"],
    ["vite-hub/sync", "sync"],
    ["vite-hub/sync/vue", "sync"],
    ["vite-hub/workflow", "workflow"],
  ] as const) {
    vi.mocked(assertFeaturePackages).mockClear()
    resolve(source)
    expect(assertFeaturePackages, source).toHaveBeenCalledExactlyOnceWith([feature])
  }
  vi.mocked(assertFeaturePackages).mockClear()
  for (const source of ["vite-hub", "vite-hub/blobs", "vite-hub/env", "vite-hub/runtime", "vite-hub/source", "vite-hub/uikit", "vite-hub/shells", "vite-hub/forges", "vite-hub/console", "vite-hub/console/uikit", "@vite-hub/forge", "@vite-hub/ui", "@vite-hub/kv", "./ui", "./notes.md", "/app/welcome.template.md?raw"]) resolve(source)
  expect(assertFeaturePackages).not.toHaveBeenCalled()
})

it("lazy-loads owner modules on demand, respects setter overrides, and handles missing or async modules", async () => {
  const loaded: string[] = []
  const installed = new Set<string>(["@vite-hub/forms", "@vite-hub/kv", "@vite-hub/sync"])
  const formsReal = await import("@vite-hub/forms/vite")
  const kvReal = await import("@vite-hub/kv/vite")
  const lazy = createLazyOwnerModules(
    (specifier) => {
      loaded.push(specifier)
      if (specifier === "@vite-hub/forms/vite") return formsReal
      if (specifier === "@vite-hub/kv/vite") return kvReal
      if (specifier === "@vite-hub/sync/vite") throw Object.assign(new Error("async module"), { code: "ERR_REQUIRE_ASYNC_MODULE" })
      throw Object.assign(new Error("missing"), { code: "ERR_MODULE_NOT_FOUND" })
    },
    packageName => installed.has(packageName),
  )

  expect(loaded).toEqual([])
  expect(lazy.has("formsVite")).toBe(true)
  expect(lazy.has("blobVite")).toBe(false)
  expect(loaded).toEqual([])

  expect(lazy.modules.blobVite).toBeUndefined()
  expect(loaded).toEqual([])

  expect(lazy.modules.formsVite).toBe(formsReal)
  expect(lazy.modules.formsVite).toBe(formsReal)
  expect(loaded).toEqual(["@vite-hub/forms/vite"])

  lazy.modules.formsVite = undefined
  expect(lazy.has("formsVite")).toBe(false)
  expect(lazy.modules.formsVite).toBeUndefined()
  lazy.modules.formsVite = formsReal
  expect(lazy.has("formsVite")).toBe(true)
  expect(lazy.modules.formsVite).toBe(formsReal)

  expect(() => lazy.modules.syncVite).toThrow("async module")
  installed.add("@vite-hub/blob")
  expect(() => lazy.modules.blobVite).toThrow("missing")
  expect(loaded).toEqual(["@vite-hub/forms/vite", "@vite-hub/sync/vite", "@vite-hub/blob/vite"])
})
