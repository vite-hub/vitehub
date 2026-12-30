import { describe, expect, it, vi } from "vitest"

import { preferViteHubImports } from "../src/doctor.ts"
import { doctorTestTimeout, packageManifest as manifest, reportRule, viteHubManifest } from "./support/doctor-fixtures.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

const app = viteHubManifest({ dependencies: { "@vite-hub/blob": "*", "@vite-hub/rate-limit": "*" } })

async function report(files: Record<string, string>) {
  return (await reportRule(preferViteHubImports, files))
    .filter(diagnostic => diagnostic.ruleId === preferViteHubImports.meta.id)
    .map(diagnostic => diagnostic.fix)
}

describe("vitehub/prefer-vite-hub-imports", () => {
  it("names the canonical Observability facade without redirecting owner-only subpaths", async () => {
    const route = [
      "export { useObservability } from \"@vite-hub/agent/observability\"",
      "export { installObservability } from \"@vite-hub/agent/observability/host\"",
      "export { posthog } from \"@vite-hub/agent/observability/posthog\"",
    ].join("\n")
    expect(await report({ "package.json": app, "server/api/observability.get.ts": route }))
      .toEqual(["Import `vite-hub/observability` instead of `@vite-hub/agent/observability`."])
    expect(await report({
      "package.json": manifest({ dependencies: { "@vite-hub/agent": "*" } }),
      "server/api/observability.get.ts": route,
    })).toEqual([])
  })

  it("names the vite-hub path for each owner import that has one", async () => {
    const suggestions = await report({
      "package.json": app,
      "server/api/upload.post.ts": [
        "import { blob } from \"@vite-hub/blob\"",
        "import { memoryRateLimitDriver } from \"@vite-hub/rate-limit/drivers/memory\"",
        "import type { AuthEventsConfiguration } from \"@vite-hub/auth\"",
        "export * from \"@vite-hub/kv\"",
        "const { runWorkflow } = await import(\"@vite-hub/workflow\")",
        "export { blob, memoryRateLimitDriver, runWorkflow }",
        "export type { AuthEventsConfiguration }",
      ].join("\n"),
      "src/presence.ts": "import { connectRealtimeRoom } from \"@vite-hub/realtime/client\"\nexport { connectRealtimeRoom }\n",
    })
    expect(suggestions.sort()).toEqual(["auth", "blob", "kv", "rate-limit/drivers/memory", "realtime/client", "workflow"]
      .map(path => `Import \`vite-hub/${path}\` instead of \`@vite-hub/${path}\`.`))
  })

  it("names the vite-hub path of the UI, docs site, Comments, and WebContainer imports", async () => {
    const suggestions = await report({
      "package.json": app,
      "src/chat.ts": "import { Markdown } from \"@vite-hub/ui\"\nimport { useMessageScroller } from \"@vite-hub/ui/headless\"\nexport { Markdown, useMessageScroller }\n",
      "scripts/manifest.ts": "import { createDocsManifest } from \"@vite-hub/docs/server\"\nexport { createDocsManifest }\n",
      "server/comments.ts": "import { defineComments } from \"@vite-hub/comments\"\nexport const comments = defineComments({})\n",
      "src/comments-demo.ts": "import { createMemoryTransport } from \"@vite-hub/comments/testing\"\nexport { createMemoryTransport }\n",
      "scripts/snapshot.ts": "import { createNodeModulesSnapshot } from \"@vite-hub/web-container/snapshot\"\nexport { createNodeModulesSnapshot }\n",
      "server/utils/limiter.ts": "import { kvRateLimitDriver } from \"@vite-hub/rate-limit/drivers/kv\"\nexport { kvRateLimitDriver }\n",
    })
    expect(suggestions.sort()).toEqual(["comments", "comments/testing", "docs/server", "rate-limit/drivers/kv", "ui", "ui/headless", "web-container/snapshot"]
      .map(path => `Import \`vite-hub/${path}\` instead of \`@vite-hub/${path}\`.`).sort())
  })

  it("names vite-hub/server for each H3 import, type-only imports too", async () => {
    const suggestions = await report({
      "package.json": app,
      "server/api/a.ts": "import { defineHandler, HTTPError } from \"h3\"\nexport default defineHandler(() => { throw new HTTPError({ status: 404 }) })\n",
      "server/api/b.ts": "import { defineHandler } from \"nitro/h3\"\nexport default defineHandler(() => \"ok\")\n",
      "server/utils/event.ts": "import type { H3Event } from \"h3\"\nexport type Event = H3Event\n",
      "server/api/c.ts": "import { defineHandler } from \"vite-hub/server\"\nimport { useStorage } from \"nitro/storage\"\nexport default defineHandler(() => useStorage())\n",
    })
    expect(suggestions.sort()).toEqual([
      "Check your imports against Nitro 3's H3 API and migrate any incompatible APIs before switching to `vite-hub/server`.",
      "Check your imports against Nitro 3's H3 API and migrate any incompatible APIs before switching to `vite-hub/server`.",
      "Import `vite-hub/server` instead of `nitro/h3`.",
    ])
    expect(await report({
      "package.json": manifest({ dependencies: { h3: "*", nitro: "*" } }),
      "server/api/a.ts": "import { defineHandler } from \"h3\"\nexport default defineHandler(() => \"ok\")\n",
    })).toEqual([])
  })

  it("recommends migrating H3 1 APIs before changing the import path", async () => {
    expect(await report({
      "package.json": manifest({ dependencies: { "vite-hub": "*", "h3": "^1.15.0", "nitro": "*" } }),
      "server/utils/stream.ts": "export { isStream } from \"h3\"\n",
    })).toEqual([
      "Check your imports against Nitro 3's H3 API and migrate any incompatible APIs before switching to `vite-hub/server`.",
    ])
  })

  it("accepts the comment marks stylesheet, which pages read as text", async () => {
    expect(await report({
      "package.json": app,
      "src/marks.ts": "import marks from \"@vite-hub/ui/comment-marks.css?raw\"\nexport { marks }\n",
    })).toEqual([])
  })

  it("accepts owner paths that have no vite-hub path", async () => {
    expect(await report({
      "package.json": app,
      "vite.config.ts": "import { hubBlob } from \"@vite-hub/blob/vite\"\nexport default { plugins: [hubBlob()] }\n",
      "my-package/vite.ts": "import type { DatabaseContributingPlugin } from \"@vite-hub/database/vite\"\nexport type Plugin = DatabaseContributingPlugin\n",
      "server/utils/notes.ts": "import { connectDatabase } from \"@vite-hub/database/connect\"\nexport const db = connectDatabase(\"env:NOTES_DATABASE_URL\")\n",
      "server/api/a.ts": "import { blob } from \"vite-hub/blob\"\nimport { kv } from \"vite-hub/kv\"\nexport { blob, kv }\n",
      ".vitehub/blob/runtime.ts": "export { blob } from \"@vite-hub/blob\"\n",
    })).toEqual([])
  })

  it("accepts apps that install an owner package without vite-hub", async () => {
    expect(await report({
      "package.json": manifest({ dependencies: { "@vite-hub/docs": "*", "@vite-hub/comments": "*" } }),
      "docs.parser.ts": "import type { DocsParserOptions } from \"@vite-hub/docs/server\"\nexport default {} satisfies DocsParserOptions\n",
      "server/comments.ts": "import { defineComments } from \"@vite-hub/comments\"\nexport const comments = defineComments({})\n",
    })).toEqual([])
  })

  it("reads the name of the workspace package that owns the file", async () => {
    const diagnostics = (await reportRule(preferViteHubImports, {
      "package.json": manifest({ name: "workspace", private: true, devDependencies: { "vite-hub": "workspace:*" } }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - playground\n",
      "packages/vite-hub/package.json": manifest({ name: "vite-hub", dependencies: { "@vite-hub/blob": "workspace:*" } }),
      "packages/vite-hub/src/blob.ts": "export * from \"@vite-hub/blob\"\n",
      "packages/agent/package.json": manifest({ name: "@vite-hub/agent", dependencies: { "@vite-hub/kv": "workspace:*" } }),
      "packages/agent/src/memory.ts": "import { kv } from \"@vite-hub/kv\"\nexport { kv }\n",
      "playground/package.json": manifest({ name: "playground", dependencies: { "vite-hub": "workspace:*" } }),
      "playground/server/api/upload.post.ts": "import { blob } from \"@vite-hub/blob\"\nexport { blob }\n",
    })).filter(diagnostic => diagnostic.ruleId === preferViteHubImports.meta.id)
    expect(diagnostics.map(diagnostic => diagnostic.file)).toEqual(["playground/server/api/upload.post.ts"])
  })

  it("accepts the source of vite-hub and its owner packages", async () => {
    expect(await report({
      "package.json": manifest({ name: "vite-hub", dependencies: { "@vite-hub/runtime": "*" } }),
      "src/blob.ts": "export * from \"@vite-hub/blob\"\n",
    })).toEqual([])
    expect(await report({
      "package.json": manifest({ name: "@vite-hub/presets", devDependencies: { "vite-hub": "*" } }),
      "src/labeller.ts": "import { defineAgent } from \"@vite-hub/agent\"\nexport const labeller = defineAgent({})\n",
    })).toEqual([])
  })
})
