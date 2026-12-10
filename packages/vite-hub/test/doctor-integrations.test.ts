import { describe, expect, it, vi } from "vitest"

import {
  commentsEntry,
  forgeErrorImports,
  markdownFilePath,
  noNuxtHubLeftovers,
  noOwnerPlugins,
  noViteHubPluginInNuxt,
  rateLimitCapabilityLimiter,
  realtimeCarets,
  realtimePersistence,
  sandboxRuntimeOptions,
  validViteHubOptions,
  workflowApiRemoved,
} from "../src/doctor/rules/integrations.ts"
import { runProjectFixture, runRuleFixture } from "vite-doctor/testkit"

import vitehubDoctorExtension from "../src/doctor.ts"
import { codes, doctorTestTimeout, lines } from "./doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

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
        "export default defineConfig({ kv: {}, env: { server: {} }, plugins: [vitehub({ preset: \"vercel\", devtools: false, sandbox: { tasks: { provider: \"vercel\" } }, observability: { logs: true }, contentImportBase: \"vite-hub/content\" })] })",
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
        "export default defineConfig({ plugins: [vitehub({ host: \"vercel\", sandbox: { tasks: true }, queue: { cache: true }, connections: true, logs: true, observability: { service: \"shop\" }, env: { prefix: \"APP_\", server: {} } })] })",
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


describe("vitehub/workflow-api-removed", () => {
  it("reports the removed Workflow functions, imported or auto-imported", async () => {
    expect(await codes(workflowApiRemoved, {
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
    })).toEqual(Array(6).fill("VHUB0041"))
  })

  it("reports removed defineWorkflow keys and context.sleep", async () => {
    expect(await codes(workflowApiRemoved, {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "export default defineWorkflow({",
        "  native: { vercel: true },",
        "  async handler(context) {",
        "    await context.sleep(\"1 day\")",
        "  },",
        "})",
      ),
    })).toEqual(Array(3).fill("VHUB0041"))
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
    expect(await codes(workflowApiRemoved, files)).toEqual(Array(4).fill("VHUB0041"))
    const result = await runRuleFixture({ rule: workflowApiRemoved, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("Write `\\\"1s\\\"` instead of `1000`")
    expect(text).toContain("Write `\\\"90s\\\"` instead of `90000`")
    expect(text).toContain("Write `\\\"30s\\\"` instead of `30000`")
    expect(text).toContain("Write `\\\"5s\\\"` instead of `5000`")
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
    expect(await codes(workflowApiRemoved, files)).toEqual(["VHUB0041", "VHUB0041"])
    const text = JSON.stringify((await runRuleFixture({ rule: workflowApiRemoved, framework: "vite", files })).diagnostics)
    expect(text).toContain("Read `items` instead of `runs`")
    expect(text).toContain("Read `driver` instead of `provider`")
  })

  it("accepts the current Workflow API", async () => {
    expect(await codes(workflowApiRemoved, {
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
