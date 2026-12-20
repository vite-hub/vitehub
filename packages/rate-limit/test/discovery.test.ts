import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { discoverRateLimitDeclarations, extractRateLimitDeclarations } from "../src/discovery.ts"
import { inspectRateLimitDefinitions } from "../src/inspect.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("Rate Limit declarations", () => {
  it("collects event-first guards inside handlers", () => {
    const file = "/project/server/api/images.post.ts"
    const source = [
      'import { requireRateLimit as requireLimit } from "@vite-hub/rate-limit"',
      "export default defineEventHandler(async (event) => {",
      "  await requireLimit(event, \"image-upload\", { failure: \"deny\", key: event.context.user.id, limit: 5, window: \"1m\" })",
      "})",
    ].join("\n")

    expect(extractRateLimitDeclarations(file, source)).toEqual([{
      guard: "requireRateLimit",
      name: "image-upload",
      policy: { enforcement: "best-effort", failure: "deny", limit: 5, window: "1m" },
      source: { column: 9, file, line: 3 },
    }])
  })

  it("collects useRateLimit() handles with the ID first", () => {
    expect(extractRateLimitDeclarations("server/jobs/sync.ts", [
      'import { useRateLimit } from "vite-hub/rate-limit"',
      'const sync = useRateLimit("sync", { limit: 2, window: "10s" })',
      "export const run = (key: string) => sync.check(key)",
    ].join("\n"))).toEqual([{
      guard: "useRateLimit",
      name: "sync",
      policy: { enforcement: "best-effort", failure: "deny", limit: 2, window: "10s" },
      source: { column: 14, file: "server/jobs/sync.ts", line: 2 },
    }])
    expect(() => extractRateLimitDeclarations("server/jobs/sync.ts", [
      'import { useRateLimit } from "vite-hub/rate-limit"',
      'export const sync = useRateLimit("sync", { limit: 1, window: "1m" }, "extra")',
    ].join("\n"))).toThrow("requires a stable ID and an optional static options object")
  })

  it("accepts useRateLimit(name) when another call declares the policy", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-reference-"))
    roots.push(root)
    await writeFile(join(root, "route.ts"), [
      'import { requireRateLimit } from "vite-hub/rate-limit"',
      'export async function route(event) { await requireRateLimit(event, "upload", { limit: 5, window: "1m" }) }',
      "",
    ].join("\n"))
    await writeFile(join(root, "job.ts"), [
      'import { useRateLimit } from "vite-hub/rate-limit"',
      'export const upload = useRateLimit("upload")',
      "",
    ].join("\n"))

    expect(extractRateLimitDeclarations("job.ts", 'import { useRateLimit } from "vite-hub/rate-limit"\nuseRateLimit("upload")')).toEqual([])
    expect(discoverRateLimitDeclarations({ rootDir: root })).toMatchObject([{ guard: "requireRateLimit", name: "upload", policy: { limit: 5, window: "1m" } }])
  })

  it("fails the build when useRateLimit(name) has no policy anywhere", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-orphan-"))
    roots.push(root)
    await writeFile(join(root, "job.ts"), [
      'import { useRateLimit } from "vite-hub/rate-limit"',
      'export const upload = useRateLimit("upload")',
      "",
    ].join("\n"))

    expect(() => discoverRateLimitDeclarations({ rootDir: root })).toThrow(/useRateLimit\("upload"\)` has no policy[\s\S]*job\.ts:2:/)
  })

  it("collects the algorithm and ignores the cost", () => {
    const [declaration] = extractRateLimitDeclarations("server/api/scrape.ts", [
      'import { checkRateLimit } from "vite-hub/rate-limit"',
      "export default async (event) => {",
      '  await checkRateLimit(event, "scrape", { algorithm: "sliding-window", cost: event.context.pages, limit: 20, window: "1m" })',
      "}",
    ].join("\n"))
    expect(declaration?.policy).toEqual({ algorithm: "sliding-window", enforcement: "best-effort", failure: "deny", limit: 20, window: "1m" })
  })

  it("ignores the limit of the call", () => {
    const [declaration] = extractRateLimitDeclarations("server/api/hooks/[id].post.ts", [
      'import { requireRateLimit } from "vite-hub/rate-limit"',
      "export default async (event) => {",
      '  await requireRateLimit(event, "webhook", { key: event.context.hook.id, keyLimit: event.context.hook.maxPerHour, limit: 60, window: "1h" })',
      "}",
    ].join("\n"))
    expect(declaration?.policy).toEqual({ enforcement: "best-effort", failure: "deny", limit: 60, window: "1h" })
  })

  it("collects checkRateLimit() calls like requireRateLimit() calls", () => {
    expect(extractRateLimitDeclarations("server/api/og.ts", [
      'import { checkRateLimit as check } from "vite-hub/rate-limit"',
      'import * as rateLimit from "@vite-hub/rate-limit"',
      "export default async (event) => {",
      '  await check(event, "og-image", { limit: 20, window: "1m" })',
      '  await rateLimit.checkRateLimit(event, "og-search", { limit: 5, window: "10s" })',
      '  await checkRateLimit(event, "og-auto", { limit: 1, window: "1m" })',
      "}",
    ].join("\n")).map(declaration => declaration.name)).toEqual(["og-image", "og-search", "og-auto"])
    expect(() => extractRateLimitDeclarations("args.ts", 'import { checkRateLimit } from "vite-hub/rate-limit"\ncheckRateLimit(event, "og")'))
      .toThrow("`checkRateLimit()` requires an event, a stable ID, and a static options object.")
  })

  it("collects framework auto-imported guards", () => {
    const source = [
      "export default defineEventHandler(async (event) => {",
      '  await requireRateLimit(event, "code-image", { failure: "deny", limit: 5, window: "1m" })',
      "})",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/server/api/code.post.ts", source)).toMatchObject([{
      name: "code-image",
      policy: { failure: "deny", limit: 5, window: "1m" },
    }])
  })

  it("collects guards through namespace imports", () => {
    const source = [
      'import * as rateLimit from "vite-hub/rate-limit"',
      "async function search(event) {",
      '  await rateLimit.requireRateLimit(event, "search", { limit: 5, window: "1m" })',
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/search.ts", source)).toMatchObject([{ name: "search" }])
  })

  it("collects guards through scoped dynamic imports", () => {
    const source = [
      "export async function upload(event) {",
      '  const { requireRateLimit: requireUploadLimit } = await import("vite-hub/rate-limit")',
      '  await requireUploadLimit(event, "image-upload", { failure: "deny", limit: 5, window: "1m" })',
      "}",
      "export async function search(event) {",
      '  const rateLimit = await import("@vite-hub/rate-limit")',
      '  await rateLimit.requireRateLimit(event, "search", { limit: 10, window: "10s" })',
      "}",
      "export async function canonicalNamespace(event) {",
      '  const requireRateLimit = await import("vite-hub/rate-limit")',
      '  await requireRateLimit.requireRateLimit(event, "canonical-namespace", { limit: 3, window: "1m" })',
      '  await requireRateLimit(event, "not-a-guard", { limit: 1, window: "1m" })',
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/limits.ts", source)).toMatchObject([
      { name: "image-upload", policy: { failure: "deny", limit: 5, window: "1m" } },
      { name: "search", policy: { limit: 10, window: "10s" } },
      { name: "canonical-namespace", policy: { limit: 3, window: "1m" } },
    ])
  })

  it("collects dynamic guards from closures declared before the import", () => {
    const source = [
      "export async function upload(event) {",
      "  async function guard() {",
      '    await requireRateLimit(event, "image-upload", { limit: 5, window: "1m" })',
      "  }",
      '  const { requireRateLimit } = await import("vite-hub/rate-limit")',
      "  await guard()",
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/limits.ts", source)).toMatchObject([
      { name: "image-upload", policy: { limit: 5, window: "1m" } },
    ])
  })

  it("ignores unrelated dynamic imports and shadowed dynamic bindings", () => {
    const source = [
      "export async function upload(event) {",
      '  const { requireRateLimit } = await import("other-package")',
      '  await requireRateLimit(event, "unrelated", { limit: 1, window: "1m" })',
      "}",
      "export async function search(event) {",
      '  const { requireRateLimit } = await import("vite-hub/rate-limit")',
      "  function local(requireRateLimit) {",
      '    return requireRateLimit(event, "shadowed", { limit: 1, window: "1m" })',
      "  }",
      '  await requireRateLimit(event, "search", { limit: 2, window: "10s" })',
      "  return local",
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/limits.ts", source)).toMatchObject([{ name: "search" }])
  })

  it("collects guards from JSX and TSX modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-jsx-"))
    roots.push(root)
    await writeFile(join(root, "route.tsx"), [
      'import { requireRateLimit } from "vite-hub/rate-limit"',
      'export async function route(event) { await requireRateLimit(event, "jsx", { limit: 1, window: "1m" }) }',
      "",
    ].join("\n"))

    expect(discoverRateLimitDeclarations({ rootDir: root })).toMatchObject([{ name: "jsx" }])
  })

  it("requires static IDs and provider policy fields", () => {
    const imported = 'import { requireRateLimit } from "@vite-hub/rate-limit"\n'
    expect(() => extractRateLimitDeclarations("args.ts", `${imported}requireRateLimit(event, "uploads")`))
      .toThrow("requires an event, a stable ID, and a static options object")
    expect(() => extractRateLimitDeclarations("dynamic.ts", `${imported}let limit = 1\nrequireRateLimit(event, "uploads", { limit, window: "1m" })`))
      .toThrow('option "limit" must be a static literal')
    expect(() => extractRateLimitDeclarations("computed.ts", `${imported}const limit = base * 2\nrequireRateLimit(event, "uploads", { limit, window: "1m" })`))
      .toThrow('option "limit" must be a static literal')
    expect(() => extractRateLimitDeclarations("id.ts", `${imported}let id = "uploads"\nrequireRateLimit(event, id, { limit: 1, window: "1m" })`))
      .toThrow("non-empty static string ID")
    expect(() => extractRateLimitDeclarations("spread.ts", `${imported}requireRateLimit(event, "uploads", { ...policy, key })`))
      .toThrow("cannot use object spreads")
    expect(() => extractRateLimitDeclarations("unknown.ts", `${imported}requireRateLimit(event, "uploads", { limit: 1, route: "/", window: "1m" })`))
      .toThrow('does not support the "route" option')
  })

  it("reads a const with a literal value in the same file", () => {
    const source = [
      'import { checkRateLimit } from "vite-hub/rate-limit"',
      "export const PUBLISH_BURST = 30",
      'const WINDOW = "1m" as const',
      'const ID = "file-upload"',
      "export async function publishBurst(event, ownerId) {",
      "  return await checkRateLimit(event, ID, { key: ownerId, limit: PUBLISH_BURST, window: WINDOW })",
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("/project/server/utils/publish-burst.ts", source)).toMatchObject([{
      name: "file-upload",
      policy: { limit: 30, window: "1m" },
    }])
  })

  it("reads the nearest const and not a binding that shadows it", () => {
    const imported = 'import { requireRateLimit } from "@vite-hub/rate-limit"\n'
    const local = `${imported}const LIMIT = 5\nexport async function route(event) {\n  const LIMIT = 10\n  await requireRateLimit(event, "search", { limit: LIMIT, window: "1m" })\n}`
    expect(extractRateLimitDeclarations("local.ts", local)).toMatchObject([{ policy: { limit: 10 } }])
    const parameter = `${imported}const LIMIT = 5\nexport async function route(event, LIMIT) {\n  await requireRateLimit(event, "search", { limit: LIMIT, window: "1m" })\n}`
    expect(() => extractRateLimitDeclarations("parameter.ts", parameter)).toThrow('option "limit" must be a static literal')
  })

  it("reads message and code of requireRateLimit() as runtime values", () => {
    const source = [
      'import { checkRateLimit, requireRateLimit } from "@vite-hub/rate-limit"',
      'requireRateLimit(event, "sync", { code: t.code, key, limit: 3, message: t("tooManyTries"), window: "1m" })',
    ].join("\n")
    expect(extractRateLimitDeclarations("worded.ts", source)).toMatchObject([{ name: "sync", policy: { limit: 3, window: "1m" } }])
    expect(() => extractRateLimitDeclarations("check.ts", 'import { checkRateLimit } from "@vite-hub/rate-limit"\ncheckRateLimit(event, "sync", { limit: 3, message: "Slow down.", window: "1m" })'))
      .toThrow('does not support the "message" option')
  })

  it("unwraps transparent TypeScript assertions", () => {
    const imported = 'import { requireRateLimit } from "@vite-hub/rate-limit"\nimport type { RequireRateLimitOptions } from "@vite-hub/rate-limit"\n'
    expect(extractRateLimitDeclarations("asserted.ts", `${imported}requireRateLimit(event, "uploads", { limit: 10 as const, window: "1m" } as const)`))
      .toMatchObject([{ name: "uploads", policy: { limit: 10, window: "1m" } }])
    expect(extractRateLimitDeclarations("satisfies.ts", `${imported}requireRateLimit(event, "uploads", { limit: 10, window: "1m" } satisfies RequireRateLimitOptions)`))
      .toMatchObject([{ name: "uploads", policy: { limit: 10, window: "1m" } }])
    expect(extractRateLimitDeclarations("id.ts", `${imported}requireRateLimit(event, "uploads" as const, { limit: 10, window: \`1m\` })`))
      .toMatchObject([{ name: "uploads", policy: { limit: 10, window: "1m" } }])
  })

  it("ignores local bindings that shadow the imported guard", () => {
    const source = [
      'import { requireRateLimit as requireLimit } from "@vite-hub/rate-limit"',
      'requireLimit(event, "uploads", { limit: 1, window: "1m" })',
      "function helper(requireLimit) {",
      '  return requireLimit(event, "local", { limit: 2, window: "1m" })',
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("shadowed.ts", source)).toHaveLength(1)

    const declarations = [
      'import { requireRateLimit as requireLimit } from "@vite-hub/rate-limit"',
      "function helper() {",
      "  function requireLimit() {}",
      '  return requireLimit(event, "local", { limit: 2, window: "1m" })',
      "}",
      'try {} catch (requireLimit) { requireLimit(event, "local", { limit: 2, window: "1m" }) }',
    ].join("\n")
    expect(extractRateLimitDeclarations("declaration-shadow.ts", declarations)).toEqual([])
  })

  it("ignores top-level bindings that own the auto-import name", () => {
    const sources = [
      [
        'import { requireRateLimit } from "other-package"',
        'requireRateLimit(event, "unrelated-import", { limit: 1, window: "1m" })',
      ],
      [
        "export function requireRateLimit() {}",
        'requireRateLimit(event, "exported-function", { limit: 1, window: "1m" })',
      ],
      [
        "export default class requireRateLimit {}",
        'requireRateLimit(event, "exported-class", { limit: 1, window: "1m" })',
      ],
      [
        "const requireRateLimit = local",
        'requireRateLimit(event, "local-variable", { limit: 1, window: "1m" })',
      ],
      [
        "enum requireRateLimit { Local }",
        'requireRateLimit(event, "local-enum", { limit: 1, window: "1m" })',
      ],
      [
        "namespace requireRateLimit { export const local = true }",
        'requireRateLimit(event, "local-namespace", { limit: 1, window: "1m" })',
      ],
      [
        'import requireRateLimit = require("other-package")',
        'requireRateLimit(event, "import-equals", { limit: 1, window: "1m" })',
      ],
    ]

    for (const [index, source] of sources.entries()) {
      expect(extractRateLimitDeclarations(`top-level-shadow-${index}.ts`, source.join("\n"))).toEqual([])
    }
  })

  it("ignores parameter and block bindings that shadow an auto-import", () => {
    const source = [
      "async function parameter(event, requireRateLimit) {",
      '  await requireRateLimit(event, "parameter", { limit: 1, window: "1m" })',
      "}",
      "async function route(event) {",
      '  await requireRateLimit(event, "before-block", { limit: 2, window: "1m" })',
      "  {",
      "    const requireRateLimit = local",
      '    await requireRateLimit(event, "block", { limit: 1, window: "1m" })',
      "  }",
      '  await requireRateLimit(event, "after-block", { limit: 3, window: "1m" })',
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("nested-shadow.ts", source)).toMatchObject([
      { name: "before-block" },
      { name: "after-block" },
    ])
  })

  it("respects var hoisting across nested statements", () => {
    const functionSource = [
      'requireRateLimit(event, "module", { limit: 1, window: "1m" })',
      "async function route(event) {",
      '  await requireRateLimit(event, "before-var", { limit: 1, window: "1m" })',
      "  if (enabled) { var requireRateLimit = local }",
      '  await requireRateLimit(event, "after-var", { limit: 1, window: "1m" })',
      "}",
    ].join("\n")
    expect(extractRateLimitDeclarations("function-var.ts", functionSource)).toMatchObject([{ name: "module" }])

    const programSource = [
      "if (enabled) { var requireRateLimit = local }",
      'requireRateLimit(event, "program-var", { limit: 1, window: "1m" })',
    ].join("\n")
    expect(extractRateLimitDeclarations("program-var.ts", programSource)).toEqual([])
  })

  it("keeps namespace and static-block bindings in their own scopes", () => {
    const source = [
      "namespace Helpers {",
      "  var requireRateLimit = local",
      '  requireRateLimit(event, "namespace-local", { limit: 1, window: "1m" })',
      "}",
      "class HelpersClass {",
      "  static {",
      "    var requireRateLimit = local",
      '    requireRateLimit(event, "static-local", { limit: 1, window: "1m" })',
      "  }",
      "}",
      'requireRateLimit(event, "module", { limit: 2, window: "1m" })',
    ].join("\n")

    expect(extractRateLimitDeclarations("nested-var-scopes.ts", source)).toMatchObject([{ name: "module" }])
  })

  it("resolves default parameters outside body var bindings", () => {
    const source = [
      "function route(",
      "  event,",
      '  limited = requireRateLimit(event, "default-parameter", { limit: 1, window: "1m" }),',
      ") {",
      "  var requireRateLimit = local",
      '  requireRateLimit(event, "body-local", { limit: 1, window: "1m" })',
      "}",
    ].join("\n")

    expect(extractRateLimitDeclarations("default-parameter.ts", source)).toMatchObject([{ name: "default-parameter" }])
  })

  it("labels each inspected Rate Limit with the guard that declares it", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-inspect-"))
    roots.push(root)
    await mkdir(join(root, "server", "api"), { recursive: true })
    await writeFile(join(root, "server", "api", "og.ts"), 'import { checkRateLimit } from "vite-hub/rate-limit"\ncheckRateLimit(event, "og", { limit: 1, window: "1m" })\n')
    await writeFile(join(root, "server", "api", "login.ts"), 'import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "login", { limit: 1, window: "1m" })\n')

    expect(inspectRateLimitDefinitions({ projectRoot: root, rootDir: root }).map(({ name, source }) => ({ name, source }))).toEqual([
      { name: "login", source: "require-rate-limit" },
      { name: "og", source: "check-rate-limit" },
    ])
  })

  it("deduplicates policies with equivalent windows", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-declarations-"))
    roots.push(root)
    await mkdir(join(root, "server", "api"), { recursive: true })
    const declaration = 'import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "uploads", { limit: 1, window: "1m" })\n'
    await writeFile(join(root, "server", "api", "first.ts"), declaration)
    await writeFile(join(root, "server", "api", "second.ts"), declaration.replace('"1m"', '"1 minute"'))

    expect(discoverRateLimitDeclarations({ rootDir: root })).toHaveLength(1)
  })

  it("reports conflicting policies with both source locations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-conflicts-"))
    roots.push(root)
    await mkdir(join(root, "server", "api"), { recursive: true })
    const declaration = (limit: number) => `import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "uploads", { limit: ${limit}, window: "1m" })\n`
    await writeFile(join(root, "server", "api", "first.ts"), declaration(1))
    await writeFile(join(root, "server", "api", "second.ts"), declaration(2))

    expect(() => discoverRateLimitDeclarations({ rootDir: root }))
      .toThrow(/Conflicting Rate Limit policies for ID "uploads"[\s\S]*first\.ts:2:1[\s\S]*second\.ts:2:1/)
  })

  it("excludes tests without excluding deployed routes named test", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-tests-"))
    roots.push(root)
    const declaration = 'import { requireRateLimit } from "vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 1, window: "1m" })\n'
    await writeFile(join(root, "rate-limit.test.ts"), declaration)
    await mkdir(join(root, "server", "api", "test"), { recursive: true })
    await writeFile(join(root, "server", "api", "test", "upload.post.ts"), declaration)

    expect(discoverRateLimitDeclarations({ rootDir: root })).toMatchObject([{ name: "upload" }])
  })
})
