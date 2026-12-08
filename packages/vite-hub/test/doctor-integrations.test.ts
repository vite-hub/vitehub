import { describe, expect, it, vi } from "vitest"

import {
  commentsEntry,
  forgeErrorImports,
  markdownFilePath,
  noNuxtHubLeftovers,
  noOwnerPlugins,
  noRemovedApis,
  noViteHubPluginInNuxt,
  rateLimitCapabilityLimiter,
  realtimeCarets,
  realtimePersistence,
  sandboxRuntimeOptions,
  validViteHubOptions,
} from "../src/doctor/rules/integrations.ts"
import { runProjectFixture, runRuleFixture } from "vite-doctor/testkit"

import vitehubDoctorExtension from "../src/doctor.ts"
import { codes, doctorTestTimeout } from "./doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

const lines = (...source: string[]) => `${source.join("\n")}\n`
const manifest = (dependencies: Record<string, string>) => JSON.stringify({ type: "module", dependencies: { vite: "^8.0.0", ...dependencies } })

describe("vitehub/realtime-carets", () => {
  it("reports CollaborationCaret next to Realtime", async () => {
    expect(await codes(realtimeCarets, {
      "src/Editor.vue": lines(
        "<script setup lang=\"ts\">",
        "import { useRealtimeTiptap } from \"vite-hub/realtime/vue\"",
        "import CollaborationCaret from \"@tiptap/extension-collaboration-caret\"",
        "const realtime = useRealtimeTiptap(\"notes\", \"a\")",
        "</script>",
      ),
    })).toEqual(["VHUB0024"])
  })

  it("accepts the carets option and apps without Realtime", async () => {
    expect(await codes(realtimeCarets, {
      "src/Editor.vue": lines(
        "<script setup lang=\"ts\">",
        "import { useRealtimeTiptap } from \"vite-hub/realtime/vue\"",
        "const realtime = useRealtimeTiptap(\"notes\", \"a\", { carets: { render: () => document.createElement(\"span\") } })",
        "</script>",
      ),
      "src/Other.vue": "<script setup lang=\"ts\">\nimport CollaborationCaret from \"@tiptap/extension-collaboration-caret\"\n</script>\n",
    })).toEqual([])
    expect(await codes(realtimeCarets, {
      "package.json": manifest({ "@vite-hub/realtime": "*" }),
      "src/Plain.vue": "<script setup lang=\"ts\">\nimport CollaborationCaret from \"@tiptap/extension-collaboration-caret\"\n</script>\n",
    })).toEqual([])
  })
})

describe("vitehub/realtime-persistence", () => {
  it("reports maxWait below debounce, including defaults, and values that are not milliseconds", async () => {
    expect(await codes(realtimePersistence, {
      "server/realtime/notes.ts": lines(
        "import { defineRealtime } from \"vite-hub/realtime\"",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: { debounce: 5000, maxWait: 1000 } })",
      ),
      "server/realtime/slow.ts": lines(
        "import { defineRealtime } from \"@vite-hub/realtime\"",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: { debounce: 20000 } })",
      ),
      "server/realtime/text.ts": lines(
        "import { defineRealtime } from \"vite-hub/realtime\"",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: { debounce: \"2s\" } })",
      ),
    })).toEqual(["VHUB0025", "VHUB0025", "VHUB0025"])
  })

  it("accepts valid and dynamic timings", async () => {
    expect(await codes(realtimePersistence, {
      "server/realtime/notes.ts": lines(
        "import { defineRealtime } from \"vite-hub/realtime\"",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: { debounce: 500, maxWait: 5000 } })",
      ),
      "server/realtime/dynamic.ts": lines(
        "import { defineRealtime } from \"vite-hub/realtime\"",
        "const debounce = Number(\"9000\")",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: { debounce, maxWait: 1000 } })",
      ),
      "server/realtime/off.ts": lines(
        "import { defineRealtime } from \"vite-hub/realtime\"",
        "export default defineRealtime({ authorize: true, document: { workspace: \"docs\" }, persistence: false })",
      ),
    })).toEqual([])
  })
})

describe("vitehub/forge-error-imports", () => {
  it("reports Forge error classes from forges", async () => {
    expect(await codes(forgeErrorImports, {
      "package.json": manifest({ "@vite-hub/forge": "*", "forges": "*" }),
      "server/utils/pr.ts": lines(
        "import { NotFoundError, repoRef } from \"forges\"",
        "export const missing = (error: unknown) => error instanceof NotFoundError && repoRef",
      ),
    })).toEqual(["VHUB0026"])
  })

  it("accepts imports from @vite-hub/forge, type imports, and apps without it", async () => {
    expect(await codes(forgeErrorImports, {
      "package.json": manifest({ "@vite-hub/forge": "*", "forges": "*" }),
      "server/utils/pr.ts": lines(
        "import { NotFoundError } from \"@vite-hub/forge\"",
        "import type { ForgeApiError } from \"forges\"",
        "import { repoRef } from \"forges\"",
        "export const missing = (error: unknown) => error instanceof NotFoundError && repoRef",
      ),
    })).toEqual([])
    expect(await codes(forgeErrorImports, {
      "server/utils/pr.ts": "import { NotFoundError } from \"forges\"\nexport { NotFoundError }\n",
    })).toEqual([])
  })
})

describe("vitehub/sandbox-runtime-options", () => {
  it("reports invalid runtimes and conflicting directories", async () => {
    expect(await codes(sandboxRuntimeOptions, {
      "server/utils/sandbox.ts": lines(
        "import { useSandbox } from \"vite-hub/sandbox\"",
        "export const a = useSandbox(\"id\", { driver: \"docker\" })",
        "export const b = useSandbox(\"id\", { driver: { kind: \"docker\" } })",
        "export const c = useSandbox(\"id\", { driver: \"trusted-host\", cwd: \"/srv\", checkout: { remote: \"r\", ref: \"main\", sha: \"x\" } })",
        "export const d = useSandbox(\"id\", { driver: \"crabbox\" })",
      ),
      "server/agents/builder.ts": lines(
        "import { defineAgent } from \"vite-hub/agent\"",
        "export default defineAgent({ sandbox: { runtime: \"local\" } })",
        "export const other = defineAgent({ sandbox: { runtime: \"cloudflare\" } })",
      ),
    })).toEqual(["VHUB0027", "VHUB0027", "VHUB0027", "VHUB0027", "VHUB0027", "VHUB0027"])
  })

  it("accepts valid runtimes and definitions it cannot read", async () => {
    expect(await codes(sandboxRuntimeOptions, {
      "server/utils/sandbox.ts": lines(
        "import { useSandbox } from \"vite-hub/sandbox\"",
        "export const a = useSandbox(\"id\", { driver: { kind: \"cloudflare\", namespace: env.SANDBOX } })",
        "export const b = useSandbox(\"id\", { driver: \"vercel\" })",
        "export const c = useSandbox(\"id\", { driver: \"crabbox\", cwd: \"/srv/app\" })",
        "export const d = useSandbox(\"id\", { ...base, driver: \"crabbox\" })",
        "export const e = useSandbox(\"id\", { driver: customRuntime })",
        "export const f = useSandbox(\"id\", { driver: \"cloudflare\" })",
        "export const g = useSandbox(\"id\", { driver: \"container\" })",
      ),
    })).toEqual([])
  })
})

describe("vitehub/rate-limit-capability-limiter", () => {
  it("reports rateLimit without a limiter", async () => {
    expect(await codes(rateLimitCapabilityLimiter, {
      "server/agents/support.ts": lines(
        "import { defineAgent } from \"vite-hub/agent\"",
        "import { rateLimit } from \"vite-hub/agent/capabilities\"",
        "export default defineAgent({ capabilities: [rateLimit({ limit: 20, window: \"1m\" }), rateLimit({ id: \"other\" })] })",
      ),
    })).toEqual(["VHUB0029", "VHUB0029"])
  })

  it("accepts a limiter and options it cannot read", async () => {
    expect(await codes(rateLimitCapabilityLimiter, {
      "server/agents/support.ts": lines(
        "import { defineAgent } from \"vite-hub/agent\"",
        "import { rateLimit } from \"vite-hub/agent/capabilities\"",
        "export default defineAgent({ capabilities: [rateLimit({ limiter }), rateLimit({ ...shared }), rateLimit(options)] })",
      ),
    })).toEqual([])
  })
})

describe("vitehub/no-vitehub-plugin-in-nuxt", () => {
  it("reports vitehub() in vite.plugins next to the module", async () => {
    expect(await codes(noViteHubPluginInNuxt, {
      "nuxt.config.ts": lines(
        "import { vitehub } from \"vite-hub\"",
        "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], vite: { plugins: [vitehub({ host: \"node\" })] } })",
      ),
    }, "nuxt")).toEqual(["VHUB0030"])
  })

  it("accepts module options and other plugins", async () => {
    expect(await codes(noViteHubPluginInNuxt, {
      "nuxt.config.ts": lines(
        "import vue from \"@vitejs/plugin-vue\"",
        "export default defineNuxtConfig({ modules: [[\"vite-hub/nuxt\", { host: \"node\" }]], vite: { plugins: [vue()] } })",
      ),
    }, "nuxt")).toEqual([])
  })
})

describe("vitehub/no-owner-plugins", () => {
  const app = manifest({ "vite-hub": "*", "@vite-hub/kv": "*", "@vite-hub/queue": "*" })

  it("reports owner plugins in a vite-hub app and names the vitehub() key", async () => {
    const result = await runRuleFixture({
      rule: noOwnerPlugins,
      framework: "vite",
      files: {
        "package.json": app,
        "vite.config.ts": lines(
          "import { hubKV } from \"@vite-hub/kv/vite\"",
          "import { hubQueue as queue } from \"@vite-hub/queue/vite\"",
          "import { hubEnv } from \"vite-hub/env/vite\"",
          "import { hubContent } from \"@vite-hub/content/vite\"",
          "import { vitehub } from \"vite-hub\"",
          "export default { plugins: [vitehub(), hubKV({ driver: \"redis\" }), queue(), hubEnv({}), hubContent()] }",
        ),
      },
    })
    expect(result.diagnostics.map(diagnostic => diagnostic.code)).toEqual(Array(4).fill("VHUB0040"))
    const fixes = result.diagnostics.map(diagnostic => diagnostic.suggestion ?? "")
    expect(fixes[0]).toContain("`vitehub({ kv: ... })`")
    expect(fixes[0]).toContain("set `kv: true`")
    expect(fixes[1]).toContain("`vitehub({ queue: ... })`")
    expect(fixes[2]).toContain("`vitehub()` turns env on by default")
    expect(fixes[3]).toContain("`vitehub()` adds it when the package is installed")
  })

  it("reports owner plugins in nuxt vite.plugins", async () => {
    expect(await codes(noOwnerPlugins, {
      "package.json": app,
      "nuxt.config.ts": lines(
        "import { hubDatabase } from \"@vite-hub/database/vite\"",
        "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], vite: { plugins: [hubDatabase()] } })",
      ),
    }, "nuxt")).toEqual(["VHUB0040"])
  })

  it("names the key of vitehub.config.ts when the file already sets it", async () => {
    const result = await runRuleFixture({
      rule: noOwnerPlugins,
      framework: "vite",
      files: {
        "package.json": app,
        "vitehub.config.ts": "export default { kv: true }\n",
        "vite.config.ts": lines(
          "import { hubKV } from \"@vite-hub/kv/vite\"",
          "import { hubQueue } from \"@vite-hub/queue/vite\"",
          "export default { plugins: [hubKV(), hubQueue()] }",
        ),
      },
    })
    const fixes = result.diagnostics.map(diagnostic => diagnostic.suggestion ?? "")
    expect(fixes[0]).toContain("`kv` of `vitehub.config.ts`")
    expect(fixes[1]).toContain("`vitehub({ queue: ... })`")
  })

  it("points owner-plugin options to the framework when it overrides the standalone file", async () => {
    const result = await runRuleFixture({
      rule: noOwnerPlugins,
      framework: "vite",
      files: {
        "package.json": app,
        "app/vitehub.config.ts": "export default { kv: true }",
        "vite.config.ts": lines(
          'import { vitehub } from "vite-hub"',
          'import { hubKV } from "@vite-hub/kv/vite"',
          'export default { root: "app", plugins: [vitehub({ kv: false }), hubKV()] }',
        ),
      },
    })
    expect(result.diagnostics[0]?.suggestion).toContain("`vitehub({ kv: ... })`")
    expect(result.diagnostics[0]?.suggestion).not.toContain("vitehub.config.ts")
  })

  it("accepts libraries without vite-hub, other files, and other hub names", async () => {
    const config = lines(
      "import { hubKV } from \"@vite-hub/kv/vite\"",
      "export default { plugins: [hubKV()] }",
    )
    expect(await codes(noOwnerPlugins, { "package.json": manifest({ "@vite-hub/kv": "*" }), "vite.config.ts": config })).toEqual([])
    expect(await codes(noOwnerPlugins, { "package.json": app, "src/plugin.ts": config })).toEqual([])
    expect(await codes(noOwnerPlugins, {
      "package.json": app,
      "vite.config.ts": lines(
        "import { hubKVOptionalPeerResolver } from \"@vite-hub/kv/vite\"",
        "import { hubKV } from \"./local-plugin\"",
        "export default { plugins: [hubKVOptionalPeerResolver(), hubKV()] }",
      ),
    })).toEqual([])
  })
})

describe("vitehub/valid-vitehub-options", () => {
  it.each(["", "vitehub: { observability: { logs: false } },"])("reports obsolete Logs keys under Nuxt overrides (%s)", async (base) => {
    expect(await codes(validViteHubOptions, {
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${base} $development: { vitehub: { observability: { logs: true }, logs: { evlog: { enabled: false } } } } })`,
    }, "nuxt")).toEqual(Array(base ? 3 : 2).fill("VHUB0031"))
  })

  it("accepts Worker vars and reports the removed secrets file", async () => {
    for (const [option, expected] of [["vars: true", []], ["vars: true, secretsFile: \".env\"", ["VHUB0031"]]] as const) {
      expect(await codes(validViteHubOptions, {
        "vite.config.ts": lines(
          'import { vitehub } from "vite-hub"',
          `export default { plugins: [vitehub({ cloudflare: { ${option} } })] }`,
        ),
      })).toEqual(expected)
    }
  })

  it("reports options that do nothing in the Vite plugin", async () => {
    expect(await codes(validViteHubOptions, {
      "vite.config.ts": lines(
        "import { defineConfig } from \"vite\"",
        "import { vitehub } from \"vite-hub\"",
        "export default defineConfig({ kv: {}, env: { server: {} }, plugins: [vitehub({ preset: \"vercel\", devtools: false, sandboxTask: { provider: \"vercel\" }, observability: { logs: true }, contentImportBase: \"vite-hub/content\" })] })",
      ),
    })).toEqual(Array(6).fill("VHUB0031"))
  })

  it("reports keys that are not ViteHub options in vitehub.config.ts", async () => {
    expect(await codes(validViteHubOptions, {
      "vitehub.config.ts": lines(
        "import { defineVitehubConfig } from \"vite-hub\"",
        "export default defineVitehubConfig({ kv: true, kvv: true, logs: { evlog: {} } })",
      ),
    })).toEqual(Array(2).fill("VHUB0031"))
    expect(await codes(validViteHubOptions, { "vitehub.config.ts": "export default { kv: true, queue: { concurrency: 2 } }\n" })).toEqual([])
  })

  it("only checks the selected standalone config and does not unwrap factories", async () => {
    const files = {
      "vite.config.ts": 'export default { root: "app" }',
      "vitehub.config.ts": "export default { ignored: true }",
      "app/vitehub.config.ts": "export default { kvv: true }",
      "app/vitehub.config.mts": "export default { ignored: true }",
    }
    expect(await codes(validViteHubOptions, files)).toEqual(["VHUB0031"])
    expect(await codes(validViteHubOptions, { ...files, "app/vitehub.config.ts": "export default defineVitehubConfig({ kvv: true })" })).toEqual([])
  })

  it("reports keys that are not ViteHub options, in Vite and in Nuxt", async () => {
    expect(await codes(validViteHubOptions, {
      "vite.config.ts": lines(
        "import { vitehub } from \"vite-hub\"",
        "export default { plugins: [vitehub({ kv: true, \"rate-limit\": true, kvv: true })] }",
      ),
    })).toEqual(Array(2).fill("VHUB0031"))
    expect(await codes(validViteHubOptions, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [[\"vite-hub/nuxt\", { databse: true }]], vitehub: { kv: true, ratelimit: true } })",
    }, "nuxt")).toEqual(Array(2).fill("VHUB0031"))
  })

  it.each([
    ["viteHubNuxt", "vitehub: { kvv: true }"],
    ["[viteHubNuxt, { kvv: true }]", ""],
  ])("reports unknown options for Nuxt module entry %s", async (entry, config) => {
    expect(await codes(validViteHubOptions, {
      "nuxt.config.ts": lines(
        "import viteHubNuxt from 'vite-hub/nuxt'",
        `export default defineNuxtConfig({ modules: [${entry}], ${config} })`,
      ),
    }, "nuxt")).toEqual(["VHUB0031"])
  })

  it("does not report unknown options whose final value is statically unset", async () => {
    expect(await codes(validViteHubOptions, {
      "vite.config.ts": lines(
        "import { vitehub } from 'vite-hub'",
        "export default { plugins: [vitehub({ kvv: true, ...{ kvv: undefined }, databse: undefined })] }",
      ),
    })).toEqual([])
    expect(await codes(validViteHubOptions, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [['vite-hub/nuxt', { databse: undefined }]] })",
    }, "nuxt")).toEqual([])
  })

  it("makes the build failure conditional when a later spread can unset a key", async () => {
    const result = await runRuleFixture({
      rule: validViteHubOptions,
      framework: "vite",
      files: {
        "vite.config.ts": lines(
          "import { vitehub } from 'vite-hub'",
          "import overrides from './options'",
          "export default { plugins: [vitehub({ kvv: true, ...overrides })] }",
        ),
      },
    })
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: "VHUB0031",
      why: expect.stringContaining("if its final value is not `undefined`"),
    })])
  })

  it("accepts connections in the Nuxt module, in the vitehub key and in inline options", async () => {
    expect(await codes(validViteHubOptions, {
      "nuxt.config.ts": lines(
        "export default defineNuxtConfig({",
        "  modules: [[\"vite-hub/nuxt\", { connections: true }]],",
        "  vitehub: { host: \"node\", connections: { management: true } },",
        "})",
      ),
    }, "nuxt")).toEqual([])
  })

  it("accepts valid options", async () => {
    expect(await codes(validViteHubOptions, {
      "vite.config.ts": lines(
        "import { defineConfig } from \"vite\"",
        "import { vitehub } from \"vite-hub\"",
        "export default defineConfig({ plugins: [vitehub({ host: \"vercel\", sandboxTask: true, queue: { cache: true }, connections: true, logs: true, observability: { service: \"shop\" }, env: { prefix: \"APP_\", server: {} } })] })",
      ),
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], vitehub: { host: \"node\", env: { server: {} }, connections: false, queue: { driver: \"postgres\" } } })\n",
    }, "nuxt")).toEqual([])
  })
})

describe("vitehub/no-nuxthub-leftovers", () => {
  it("reports the NuxtHub module, hub key, and imports", async () => {
    expect(await codes(noNuxtHubLeftovers, {
      "package.json": JSON.stringify({ type: "module", dependencies: { "nuxt": "^4.0.0", "vue": "^3.5.0", "vite-hub": "*" } }),
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"@nuxthub/core\", \"vite-hub/nuxt\"], hub: { kv: true } })\n",
      "server/api/a.ts": "import { kv } from \"hub:kv\"\nimport { db } from \"@nuxthub/db\"\nexport { kv, db }\n",
    }, "nuxt")).toEqual(["VHUB0032", "VHUB0032", "VHUB0032", "VHUB0032"])
  })

  it("reports schema imports and NuxtHub helper calls", async () => {
    expect(await codes(noNuxtHubLeftovers, {
      "package.json": JSON.stringify({ type: "module", dependencies: { "vite-hub": "*" } }),
      "shared/types/db.ts": "import type { chats } from \"hub:db:schema\"\nexport type Chat = typeof chats.$inferSelect\n",
      "server/routes/assets/[...pathname].get.ts": "export default defineEventHandler(event => hubBlob().serve(event, \"a\"))\n",
      "server/api/pages.ts": "export default defineEventHandler(() => hubKV().keys())\n",
    }, "nuxt")).toEqual(["VHUB0032", "VHUB0032", "VHUB0032"])
  })

  it("accepts local helpers named like NuxtHub ones, the ViteHub plugins, and blob.delete()", async () => {
    expect(await codes(noNuxtHubLeftovers, {
      "package.json": JSON.stringify({ type: "module", dependencies: { "vite-hub": "*" } }),
      "server/utils/storage.ts": "function hubKV() { return {} }\nexport const store = hubKV()\n",
      "vite.config.ts": "import { hubDatabase } from \"@vite-hub/database/vite\"\nimport { hubKV } from \"@vite-hub/kv/vite\"\nexport default { plugins: [hubDatabase(), hubKV()] }\n",
      "server/api/images/[pathname].delete.ts": "import { blob } from \"vite-hub/blob\"\nexport default defineEventHandler(() => blob.delete(\"a.png\"))\n",
      "server/api/other.ts": "const files = { delete: (key: string) => key }\nexport default defineEventHandler(() => files.delete(\"a\"))\n",
    }, "nuxt")).toEqual([])
  })

  it("reports installed packages that need @nuxthub/core, and only those", async () => {
    const installed = (name: string, fields: Record<string, Record<string, string>>) => ({ [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0", ...fields }) })
    let configText = ""
    const run = (dependencies: Record<string, string>, modules: string) => runProjectFixture({
      framework: "nuxt",
      files: {
        "package.json": JSON.stringify({ type: "module", dependencies: { nuxt: "^5.0.0", ...dependencies } }),
        "nuxt.config.ts": configText = `export default defineNuxtConfig({ modules: [${modules}], vitehub: { host: "node", database: true } })\n`,
        ...installed("@evlog/nuxthub", { peerDependencies: { "@nuxthub/core": "^0.10.12", "evlog": "^2.0.0" } }),
        ...installed("hub-tools", { dependencies: { "@nuxthub/core": "^0.10.12" } }),
        ...installed("dev-peer", { devDependencies: { "@nuxthub/core": "^0.10.12" } }),
        ...installed("kv-peer", { peerDependencies: { "@nuxthub/kv": "^1.0.0" } }),
        ...installed("@nuxt/content", { peerDependencies: { "better-sqlite3": "*" } }),
      },
      extensions: [vitehubDoctorExtension],
      run: { rules: noNuxtHubLeftovers.meta.id },
    })
    const result = await run({ "vite-hub": "*", "@evlog/nuxthub": "^1.0.0", "hub-tools": "^1.0.0", "dev-peer": "^1.0.0", "kv-peer": "^1.0.0", "@nuxt/content": "^3.0.0" }, "\"vite-hub/nuxt\", \"@evlog/nuxthub\", \"kv-peer\", \"@nuxt/content\"")
    const found = result.diagnostics.filter(diagnostic => diagnostic.code === "VHUB0032")
    expect(found.map(diagnostic => [diagnostic.message, diagnostic.why?.slice(0, 70)])).toEqual([
      [expect.any(String), "`@evlog/nuxthub` lists `@nuxthub/core` in its peerDependencies, so the"],
      [expect.any(String), "`hub-tools` lists `@nuxthub/core` in its dependencies, so the package "],
    ])
    expect(found.map(diagnostic => diagnostic.range && configText.slice(diagnostic.range.start, diagnostic.range.end))).toEqual([
      "\"@evlog/nuxthub\"",
      expect.stringMatching(/^modules: \[/),
    ])
    const before = await run({ "@nuxthub/core": "^0.10.12", "@evlog/nuxthub": "^1.0.0" }, "\"@nuxthub/core\", \"@evlog/nuxthub\"")
    expect(before.diagnostics.filter(diagnostic => diagnostic.code === "VHUB0032")).toEqual([])
  })

  it("accepts ViteHub config and apps that still use only NuxtHub", async () => {
    expect(await codes(noNuxtHubLeftovers, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], vitehub: { host: \"node\", kv: true } })\n",
      "server/api/a.ts": "import { kv } from \"vite-hub/kv\"\nexport { kv }\n",
    }, "nuxt")).toEqual([])
    expect(await codes(noNuxtHubLeftovers, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"@nuxthub/core\"], hub: { kv: true } })\n",
      "server/api/a.ts": "import { kv } from \"hub:kv\"\nexport { kv }\n",
    }, "nuxt")).toEqual([])
  })
})

describe("vitehub/no-removed-apis", () => {
  it("reports removed paths, renamed exports, and removed options", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { runSandboxTask } from \"vite-hub/sandbox-task\"",
        "import { cms } from \"vite-hub/content/presets/cms\"",
        "import { cost, gmail } from \"vite-hub/agent/capabilities\"",
        "import { documents } from \"@vite-hub/content/collections\"",
        "import { useObservability } from \"vite-hub/agent/observability\"",
        "export const tools = [cost(), gmail({ mode: \"draft\" })]",
        "export const pages = documents({ route: id => `/blog/${id}` })",
        "export { runSandboxTask, cms, useObservability }",
      ),
      "server/api/reminders.post.ts": "import { schedules } from \"vite-hub/schedule/runtime\"\nexport const create = () => schedules.create({ target: \"reminder\", cron: \"0 9 * * *\" })\n",
      "src/Chat.vue": "<script setup lang=\"ts\">\nimport { AgentChat, AgentFileTree } from \"@vite-hub/ui\"\n</script>\n",
      "server/api/notes.ts": "import { checkSandboxTask, resolveSandboxTaskRunner, runSandboxTask, type SandboxTaskRunner } from \"vite-hub/sandbox/task\"\nexport { checkSandboxTask, resolveSandboxTaskRunner, runSandboxTask, type SandboxTaskRunner }\n",
    })).toEqual(Array(13).fill("VHUB0033"))
  })

  it("reports the old Sandbox Task options: handler and a number timeout", async () => {
    expect(await codes(noRemovedApis, {
      "server/sandbox-tasks/a.ts": lines(
        "import { defineSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default defineSandboxTask({ handler: async () => null, timeout: 30000 })",
      ),
    })).toEqual(["VHUB0033", "VHUB0033"])
    expect(await codes(noRemovedApis, {
      "server/sandbox-tasks/a.ts": lines(
        "import { defineSandboxTask } from \"vite-hub/sandbox/task\"",
        "export default defineSandboxTask({ run: async () => null, timeout: \"30s\" })",
      ),
    })).toEqual([])
  })

  it("reports the renamed Blob error codes", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/files.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error] = await blob.get(\"a.txt\")",
        "  if (error?.code === \"BLOB_R0027\" || error?.code === \"BLOB_R0034\") return null",
        "  return error?.code === \"BLOB_STORE_NOT_FOUND\"",
        "}",
      ),
    })).toEqual(Array(2).fill("VHUB0033"))
  })

  it("reports the removed Rate Limit result types and error codes", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/limited.ts": lines(
        "import { checkRateLimit, type CheckRateLimitErrorCode, type RateLimitPeekResult } from \"vite-hub/rate-limit\"",
        "export const limited = async (request: Request) => {",
        "  const [error] = await checkRateLimit(request, \"api\", { key: \"a\", limit: 1, window: \"1m\" })",
        "  return error?.code === \"RATE_LIMIT_R0013\" || error?.code === \"RATE_LIMIT_LIMITED\"",
        "}",
        "export type { CheckRateLimitErrorCode, RateLimitPeekResult }",
      ),
    })).toEqual(Array(3).fill("VHUB0033"))
  })

  it("reports Database exports that moved and number durations", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { useDatabaseBinding, withIdempotency } from \"vite-hub/database\"",
        "export const run = () => withIdempotency(\"k\", async () => 1, { ttl: 3600 })",
        "export { useDatabaseBinding }",
      ),
    })).toEqual(["VHUB0033", "VHUB0033"])
  })

  it("reports the removed Workflow functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { cancelWorkflow, getWorkflowRun, startWorkflow } from \"vite-hub/workflow\"",
        "export const run = () => startWorkflow(\"onboard\", {})",
        "export const cancel = () => cancelWorkflow(\"onboard\", \"run-1\")",
        "export const get = () => getWorkflowRun(\"onboard\", \"run-1\")",
      ),
      "server/api/auto.ts": lines(
        "export const resume = () => resumeWorkflow(\"token\", {})",
        "export const defer = () => deferWorkflow(\"onboard\", {})",
        "export const signal = createSignal(\"approved\")",
      ),
    })).toEqual(Array(6).fill("VHUB0033"))
  })

  it("reports the removed Queue functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { createQueueClient, dynamicQueue, sendQueue } from \"vite-hub/queue\"",
        "export const send = () => sendQueue(\"welcome\", {})",
        "export const dynamic = () => dynamicQueue.send(\"welcome\", {})",
        "export const client = () => createQueueClient({ driver: \"local\" })",
      ),
      "server/api/auto.ts": lines(
        "export const send = () => sendQueue(\"welcome\", {})",
        "export const defer = () => deferQueue(\"welcome\", {})",
      ),
    })).toEqual(Array(5).fill("VHUB0033"))
  })

  it("reports the removed Schedule functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { cancelSchedule, getSchedule, listSchedules, runSchedule, startSchedule } from \"vite-hub/schedule\"",
        "export const run = () => runSchedule(\"report\")",
        "export const start = () => startSchedule(\"reminder\", { at: new Date() })",
        "export const get = () => getSchedule(\"sched_1\")",
        "export const list = () => listSchedules()",
        "export const cancel = () => cancelSchedule(\"sched_1\")",
      ),
      "server/api/auto.ts": "export const start = () => startSchedule(\"reminder\", { at: new Date() })\n",
    })).toEqual(Array(6).fill("VHUB0033"))
  })

  it("reports removed defineWorkflow keys and context.sleep", async () => {
    expect(await codes(noRemovedApis, {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "export default defineWorkflow({",
        "  native: { vercel: true },",
        "  async handler(context) {",
        "    await context.sleep(\"1 day\")",
        "  },",
        "})",
      ),
    })).toEqual(Array(3).fill("VHUB0033"))
  })

  it("reports the removed handler and context fields of defineSchedule", async () => {
    const files = {
      "server/schedules/report.ts": lines(
        "import { defineSchedule } from \"vite-hub/schedule\"",
        "export const other = (context) => context.runId",
        "export default defineSchedule({",
        "  async handler(context) {",
        "    await send(context.idempotencyKey, context.scheduledAt)",
        "  },",
        "})",
      ),
      "server/schedules/digest.ts": lines(
        "import { defineSchedule } from \"vite-hub/schedule\"",
        "export default defineSchedule({ run: ({ attemptId, id }) => [attemptId, id] })",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Rename `handler` to `run`")
    expect(text).toContain("no longer has `idempotencyKey`")
    expect(text).toContain("no longer has `attemptId`")
  })

  it("reports number durations of the Workflow rename table", async () => {
    const files = {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow as define } from \"vite-hub/workflow\"",
        "export const wait = (step) => step.sleep(\"local\", 2000)",
        "export const ignore = (define) => define({ run(event, step) { step.sleep(\"other\", 2000) } })",
        "export default define({",
        "  async run(event, workflowStep) {",
        "    await workflowStep.sleep(\"cool down\", 1000)",
        "    await workflowStep.sleep(\"later\", 90000)",
        "    await workflowStep.sleep(\"fine\", \"1s\")",
        "    await workflowStep.do(\"send\", { timeout: 30000 }, async () => 1)",
        "    await workflowStep.waitForEvent(\"ready\", { timeout: 5000 })",
        "    const unrelated = (workflowStep) => workflowStep.sleep(\"shadow\", 2000)",
        "  },",
        "})",
      ),
      "server/utils/other.ts": "export const wait = (step: { sleep: (name: string, ms: number) => void }) => step.sleep(\"x\", 1000)\n",
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(4).fill("VHUB0033"))
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("Write `\\\"1s\\\"` instead of `1000`")
    expect(text).toContain("Write `\\\"90s\\\"` instead of `90000`")
    expect(text).toContain("Write `\\\"30s\\\"` instead of `30000`")
    expect(text).toContain("Write `\\\"5s\\\"` instead of `5000`")
  })

  it("reports number durations of the KV rename table", async () => {
    const files = {
      "server/api/a.ts": lines(
        "import { kv } from \"vite-hub/kv\"",
        "export const count = () => kv.increment(\"hits\", 60)",
        "export const fine = () => kv.increment(\"hits\", { by: 2, ttl: \"1m\" })",
        "export const hold = () => kv.lock(\"job\", { ttl: 30, wait: 5 }).run(() => 1)",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Write `{ ttl: \\\"1m\\\" }` instead of `60`")
    expect(text).toContain("Write `\\\"30s\\\"` instead of `30`")
  })

  it("reports the KV set durations, the list keys field, and the removed get types", async () => {
    const files = {
      "server/api/a.ts": lines(
        "import { kv } from \"vite-hub/kv\"",
        "export const save = () => kv.set(\"a\", 1, { ttl: 60 })",
        "export const many = () => kv.setMany([{ key: \"a\", value: 1 }], { ttl: 60 })",
        "export const fine = () => kv.set(\"a\", 1, { ttl: \"1m\" })",
        "export const keys = async () => {",
        "  const [error, page] = await kv.list({ prefix: \"a\" })",
        "  return page?.keys",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Write `\\\"1m\\\"` instead of `60`")
    expect(text).toContain("items")
  })

  it("reports the Browser rename table", async () => {
    const files = {
      "server/browsers/page.ts": lines(
        "import { defineBrowser, runBrowserAction } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  handler: async (input, { browser }) => browser.run(\"screenshot\", input),",
        "})",
        "export const old = () => runBrowserAction(\"pdf\", \"https://example.com\")",
      ),
      "server/api/other.ts": "export const go = (browser: { run(): void }) => browser.run()\n",
      "server/api/unrelated.ts": lines(
        "import { useBrowser } from \"vite-hub/browser\"",
        "export const go = (browser: { run(): void }) => browser.run()",
        "export const shot = () => useBrowser().screenshot(\"https://example.com\")",
      ),
      "server/browsers/alias.ts": lines(
        "import { defineBrowser } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  handler: async (input, { browser: tab }) => tab.run(\"pdf\", input),",
        "})",
      ),
      "server/browsers/context.ts": lines(
        "import { defineBrowser } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  async handler(input, context) {",
        "    return await context.browser.run(\"pdf\", input)",
        "  },",
        "})",
      ),
      "server/api/driver.ts": lines(
        "import { cloudflareBrowser } from \"vite-hub/browser/drivers/cloudflare\"",
        "export const driver = cloudflareBrowser({ engine: \"chromium\" })",
      ),
      "server/api/legacy.ts": lines(
        "import { createBrowser } from \"vite-hub/browser\"",
        "import { localBrowser } from \"vite-hub/browser/providers/local\"",
        "export const client = createBrowser({ provider: localBrowser() })",
      ),
      "server/api/durations.ts": lines(
        "import { createBrowser } from \"vite-hub/browser\"",
        "import { localBrowser } from \"vite-hub/browser/drivers/local\"",
        "const browser = createBrowser({ driver: localBrowser({ startupTimeout: 15000 }) })",
        "export const share = async () => {",
        "  const session = await browser.open()",
        "  return await session.handoff({ audience: \"worker\", mode: \"live\", ttl: 60000 })",
        "}",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`runBrowserAction()` no longer exists in `vite-hub/browser`")
    expect(text).toContain("`browser.run()` no longer exists in `vite-hub/browser`")
    expect(text).toContain("useBrowser().screenshot(url)")
    expect(text).toContain("require: [\\\"liveHandoff\\\"]")
    expect(text).toContain("`localBrowser()` no longer exists in `vite-hub/browser/providers/local`")
    expect(text).toContain("`vite-hub/browser/drivers/local`")
    expect(text).toContain("`createBrowser()` no longer reads `provider`")
    expect(text).toContain("Write `\\\"15s\\\"` instead of `15000`")
    expect(text).toContain("Write `\\\"1m\\\"` instead of `60000`")
    const removedRun = result.diagnostics.map(diagnostic => JSON.stringify(diagnostic)).filter(message => message.includes("`browser.run()` no longer exists"))
    expect(removedRun.some(message => message.includes("other.ts") || message.includes("unrelated.ts"))).toBe(false)
    expect(["page.ts", "alias.ts", "context.ts"].every(file => removedRun.some(message => message.includes(file)))).toBe(true)
  })

  it("reports the Sandbox rename table", async () => {
    const files = {
      "server/api/build.ts": lines(
        "import { resolveSandbox, type VercelSandboxOptions } from \"vite-hub/sandbox\"",
        "import { useSandbox } from \"vite-hub/sandbox\"",
        "export const old = () => resolveSandbox({ runtime: \"vercel\" }, {})",
        "export const run = async () => {",
        "  const sandbox = useSandbox()",
        "  return await sandbox.exec(\"ls\", [], { timeout: 5000 })",
        "}",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("useSandbox(id?")
    expect(text).toContain("@vite-hub/sandbox/drivers/vercel")
    expect(text).toContain("Write `\\\"5s\\\"` instead of `5000`")
  })

  it("reports the Workspace rename table", async () => {
    const files = {
      "server/workspaces/docs.ts": lines(
        "import { source } from \"vite-hub/workspace\"",
        "export const docs = source.github({ repo: \"acme/docs\" })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    expect(JSON.stringify(result.diagnostics)).toContain("`github(options)`")
  })

  it("reports the adapters that left the Agent channels entry", async () => {
    const files = {
      "server/channels/payments.ts": lines(
        "import { stripe, type StripeEvent } from \"@vite-hub/agent/channels\"",
        "import { slack } from \"@vite-hub/agent/channels\"",
        "export default [stripe, slack]",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`stripe()` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("`StripeEvent` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("vite-hub/channels/adapters")
    expect(text).not.toContain("slack()")
  })

  it("ignores an app function that shares a name with a removed adapter export", async () => {
    const files = {
      "server/utils/webhook.ts": "export const webhook = () => 1",
      "server/api/hook.ts": "export default () => webhook()",
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "nuxt", files })
    expect(JSON.stringify(result.diagnostics)).not.toContain("webhook()")
  })

  it("reports the removed Workspace files entry and the abortSignal option", async () => {
    const files = {
      "server/api/files.ts": lines(
        "import { useWorkspaceFiles } from \"vite-hub/workspace/files\"",
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "export default async () => {",
        "  const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
        "  const [, session] = await workspace.startSession({ abortSignal: AbortSignal.timeout(1000) })",
        "  await session.exec(\"ls\", [], { abortSignal: AbortSignal.timeout(1000) })",
        "  return useWorkspaceFiles",
        "}",
        "export const deploy = async (session: SDK) => session.close({ abortSignal: AbortSignal.timeout(1000) })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`vite-hub/workspace/files` no longer exists")
    expect(text).toContain("`workspace.startSession()` no longer reads `abortSignal`")
    expect(text).toContain("`session.exec()` no longer reads `abortSignal`")
    expect(text).not.toContain("`session.close()` no longer reads `abortSignal`")
  })

  it("reports the Shell rename table", async () => {
    const files = {
      "server/api/search.ts": lines(
        "import { createShellRuntime, type ShellSession } from \"vite-hub/shell\"",
        "export const shell = (driver: never) => createShellRuntime({ driver })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("useShell({ workspace")
    expect(text).toContain("`ShellSession`")
    expect(text).toContain("`close()`")
  })

  it("reports renamed session file methods of the Sandbox rename table", async () => {
    const files = {
      "server/utils/runtime.ts": lines(
        "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
        "export const files = { async read(path: string) { return null }, write: async () => {}, exists: async () => true }",
        "export const session = { files: { async read(path: string) { return null }, remove: async () => {} } }",
        "export const copy = async (open: { files: { read(path: string): Promise<null>, move(a: string, b: string): Promise<void> } }) => {",
        "  await open.files.read(\"a\")",
        "  await open.files.move(\"a\", \"b\")",
        "  await open.other.read(\"a\")",
        "}",
      ),
      "server/utils/unrelated.ts": "export const read = (open: { files: { read(): void } }) => open.files.read()\n",
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const messages = result.diagnostics.map(diagnostic => JSON.stringify(diagnostic))
    expect(messages.filter(message => message.includes("server/utils/runtime.ts"))).toHaveLength(4)
    expect(messages.some(message => message.includes("unrelated.ts"))).toBe(false)
    const text = JSON.stringify(result.diagnostics)
    for (const [from, to] of [["read", "readFile"], ["remove", "rm"], ["move", "rename"]]) expect(text).toContain(`Rename \`files.${from}\` to \`files.${to}\``)
  })

  it("reports renamed result fields of the Workflow rename table", async () => {
    const files = {
      "server/api/runs.ts": lines(
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const list = async () => {",
        "  const [error, page] = await useWorkflow(\"onboard\").list()",
        "  const unrelated = (page) => page.runs",
        "  return page?.runs",
        "}",
        "export const read = async (id: string) => {",
        "  const [error, run] = await useWorkflow(\"onboard\").get(id)",
        "  return run?.provider",
        "}",
      ),
      "server/api/other.ts": lines(
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const ok = async (page: { runs: string[] }) => page.runs",
        "export const fine = async () => {",
        "  const [error, page] = await useWorkflow(\"onboard\").list()",
        "  return page?.items",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(["VHUB0033", "VHUB0033"])
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Read `items` instead of `runs`")
    expect(text).toContain("Read `driver` instead of `provider`")
  })

  it("reports the renamed Blob object fields, list field and put option", async () => {
    const files = {
      "server/api/files.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error, object] = await blob.head(\"a.txt\")",
        "  const [listError, page] = await blob.list()",
        "  await blob.put(\"a.txt\", \"a\", { customMetadata: { a: \"b\" } })",
        "  return [object?.httpEtag, object?.customMetadata, page?.blobs]",
        "}",
      ),
      "server/api/current.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error, object] = await blob.head(\"a.txt\")",
        "  const [listError, page] = await blob.list()",
        "  await blob.put(\"a.txt\", \"a\", { metadata: { a: \"b\" } })",
        "  return [object?.etag, object?.metadata, page?.items]",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(4).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Read `etag` instead of `httpEtag`")
    expect(text).toContain("Read `metadata` instead of `customMetadata`")
    expect(text).toContain("Read `items` instead of `blobs`")
    expect(text).toContain("Rename `customMetadata` to `metadata`")
  })

  it("accepts the current Workflow API", async () => {
    expect(await codes(noRemovedApis, {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "export default defineWorkflow({",
        "  async run(event, step) {",
        "    await step.sleep(\"cool down\", \"1 day\")",
        "    return await step.do(\"load\", async () => event.payload)",
        "  },",
        "})",
      ),
      "server/api/start.ts": "import { useWorkflow } from \"vite-hub/workflow\"\nexport const start = () => useWorkflow(\"onboard\").start({})\n",
    })).toEqual([])
  })

  it("accepts current APIs", async () => {
    expect(await codes(noRemovedApis, {
      "server/utils/a.ts": lines(
        "import { useSandboxTask } from \"vite-hub/sandbox/task\"",
        "import { cmsContentAuthorize } from \"vite-hub/cms/access\"",
        "import { usage, gmail } from \"vite-hub/agent/capabilities\"",
        "import { documents } from \"@vite-hub/content/collections\"",
        "export const tools = [usage(), gmail({ operations: [\"search\", \"read\", \"draft\"] })]",
        "export const pages = documents({ url: page => `/blog/${page.id}` })",
        "export { useSandboxTask, cmsContentAuthorize }",
      ),
      "server/api/reminders.post.ts": "import { useSchedule } from \"vite-hub/schedule\"\nexport const create = () => useSchedule(\"reminder\").start({ cron: \"0 9 * * *\" })\n",
      "src/Chat.vue": "<script setup lang=\"ts\">\nimport { Chat, FileTree } from \"@vite-hub/ui\"\n</script>\n",
    })).toEqual([])
  })
})

describe("vitehub/markdown-file-path", () => {
  it("reports relative string paths", async () => {
    expect(await codes(markdownFilePath, {
      "server/agents/review/agent.ts": "import { renderMarkdownFile } from \"vite-hub/markdown-template/file\"\nexport const prompt = await renderMarkdownFile(\"./reply.md\")\n",
    })).toEqual(["VHUB0034"])
  })

  it("accepts file URLs, absolute paths, and variables", async () => {
    expect(await codes(markdownFilePath, {
      "server/agents/review/agent.ts": lines(
        "import { renderMarkdownFile } from \"@vite-hub/markdown-template/file\"",
        "export const a = await renderMarkdownFile(new URL(\"./reply.md\", import.meta.url))",
        "export const b = await renderMarkdownFile(\"/srv/templates/reply.md\")",
        "export const c = await renderMarkdownFile(path)",
      ),
    })).toEqual([])
  })
})

describe("vitehub/comments-entry", () => {
  it("reports a default export next to comments", async () => {
    expect(await codes(commentsEntry, {
      "server/comments.ts": lines(
        "import { defineComments } from \"vite-hub/comments\"",
        "export const comments = defineComments({})",
        "export default defineComments({})",
      ),
    })).toEqual(["VHUB0035"])
  })

  it("reports defineComments exported under another name and a dynamic database", async () => {
    expect(await codes(commentsEntry, {
      "server/comments.ts": lines(
        "import { defineComments } from \"vite-hub/comments\"",
        "const name = \"analytics\"",
        "export const threads = defineComments({ database: name })",
      ),
    })).toEqual(["VHUB0035", "VHUB0035"])
  })

  it("accepts the live and operations forms", async () => {
    expect(await codes(commentsEntry, {
      "server/comments.ts": "import { defineComments } from \"vite-hub/comments\"\nexport const comments = defineComments({ database: \"analytics\" })\n",
    })).toEqual([])
    expect(await codes(commentsEntry, {
      "server/comments.ts": "import { defineComments } from \"vite-hub/comments\"\nexport default defineComments({})\n",
      "server/utils/comments.ts": "import { defineComments } from \"vite-hub/comments\"\nexport const threads = defineComments({ database: name })\n",
    })).toEqual([])
    expect(await codes(commentsEntry, {
      "server/comments.ts": "import { defineComments } from \"vite-hub/comments\"\nexport default defineComments({ database: name })\n",
    })).toEqual([])
  })
})

describe("second review regressions", () => {
  it("ignores type-only Realtime imports and reads static template literals", async () => {
    expect(await codes(realtimeCarets, {
      "src/Plain.vue": "<script setup lang=\"ts\">\nimport type { RealtimeDefinition } from \"vite-hub/realtime\"\nimport CollaborationCaret from \"@tiptap/extension-collaboration-caret\"\n</script>\n",
    })).toEqual([])
    expect(await codes(commentsEntry, {
      "server/comments.ts": "import { defineComments } from \"vite-hub/comments\"\nexport const comments = defineComments({ database: `analytics` })\n",
    })).toEqual([])
  })
})
