import { relative } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { runProjectFixture, runRuleFixture } from "vite-doctor/testkit"
import { createRule } from "vite-doctor/extension"
import type { PluginOption } from "vite"
import type { DoctorPluginApi } from "vite-doctor/extension"

import vitehubDoctorExtension, { destructureResultTuples, noInternalImports, noServerImportsInClient } from "../src/doctor.ts"
import { vitehub } from "../src/index.ts"
import { codes, doctorTestTimeout, nuxtAutoImportCodes, nuxtServerAutoImportsConfig, projectCodes } from "./doctor-helpers.ts"
import { resolver, type ViteHubReference } from "../src/doctor/ast.ts"
import { inventoryName, viteHubInventory } from "../src/doctor/inventory.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

function doctorPluginApi(plugins: PluginOption[]): DoctorPluginApi | undefined {
  for (const plugin of plugins) {
    const api = Array.isArray(plugin)
      ? doctorPluginApi(plugin)
      : plugin && "api" in plugin && plugin.name === "vite-hub/doctor" ? plugin.api?.doctor : undefined
    if (api) return api
  }
}

describe("vitehub/no-internal-imports", () => {
  it("reports internal and generated imports", async () => {
    expect(await codes(noInternalImports, {
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/_internal/kv\"",
        "import { isPlainObject } from \"@vite-hub/internal/object\"",
        "import state from \"@vite-hub/queue/internal/runtime/state\"",
        "export * from \"@vite-hub/sandbox/internal/task/runtime\"",
        "const env = await import(\"../../.vitehub/env/server.ts\")",
        "export { kv, isPlainObject, state, env }",
      ].join("\n"),
    })).toEqual(["VHUB0001", "VHUB0001", "VHUB0001", "VHUB0001", "VHUB0001"])
  })

  it("accepts public paths and generated aliases", async () => {
    expect(await codes(noInternalImports, {
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "import { useServerEnv } from \"vite-hub/env\"",
        "import { defineQueue } from \"@vite-hub/queue\"",
        "import internal from \"./internal/helper.ts\"",
        "export { kv, useServerEnv, defineQueue, internal }",
      ].join("\n"),
      "server/api/internal/helper.ts": "export default 1\n",
      ".vitehub/agent/registry.ts": "export { agent } from \"vite-hub/_internal/agent\"\n",
    })).toEqual([])
  })
})

describe("vitehub/no-internal-imports generated aliases", () => {
  it("reports private #vitehub aliases and Nuxt generated files", async () => {
    expect(await codes(noInternalImports, {
      "server/api/a.ts": [
        'import { registry } from "#vitehub/agent/registry"',
        'import config from "#vitehub/kv/config"',
        'import wrapper from "../../.nuxt/vitehub/agent/netlify-function.mjs"',
        "export { registry, config, wrapper }",
      ].join("\n"),
    })).toEqual(["VHUB0001", "VHUB0001", "VHUB0001"])
  })

  it("accepts generated declarations loaded from a declaration file", async () => {
    expect(await codes(noInternalImports, {
      "env.d.ts": 'import "./.vitehub/queue.d.ts"\n',
    })).toEqual([])
  })

  it("accepts the documented #vitehub aliases", async () => {
    expect(await codes(noInternalImports, {
      "server/api/a.ts": [
        'import { usePublicEnv } from "#vitehub/env/public"',
        'import auth from "#vitehub/auth/server"',
        'import welcome from "#vitehub/emails/welcome"',
        'import { schedules } from "#vitehub/schedule/registry"',
        "export { usePublicEnv, auth, welcome, schedules }",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/no-server-imports-in-client", () => {
  it("reports server-only imports in Vue components and Nuxt app code", async () => {
    expect(await codes(noServerImportsInClient, {
      "src/App.vue": "<script setup lang=\"ts\">\nimport { useServerEnv } from \"#vitehub/env/server\"\nconst env = useServerEnv()\n</script>\n<template><div>{{ env }}</div></template>\n",
    })).toEqual(["VHUB0002"])
    expect(await codes(noServerImportsInClient, {
      "app/composables/useMail.ts": "import { email } from \"vite-hub/email\"\nexport const useMail = () => email\n",
      "app/pages/index.vue": "<script setup lang=\"ts\">\nimport { useDatabase } from \"vite-hub/database\"\nconst db = useDatabase()\n</script>\n<template><div>{{ db }}</div></template>\n",
    }, "nuxt")).toEqual(["VHUB0002", "VHUB0002"])
  })

  it("checks the generated auth server alias in client files", async () => {
    expect(await codes(noServerImportsInClient, {
      "src/App.vue": '<script setup>import auth from "#vitehub/auth/server"</script>',
      "server/api/auth.ts": 'export { default } from "#vitehub/auth/server"',
    })).toEqual(["VHUB0002"])
  })

  it("accepts inline type specifiers but reports mixed and side-effect declarations", async () => {
    expect(await codes(noServerImportsInClient, {
      "app/utils/types.ts": [
        'import { type EnvAccessContext } from "vite-hub/env/server"',
        'export { type EnvAccessContext as Access } from "vite-hub/env/server"',
        'export type * from "vite-hub/env/server"',
      ].join("\n"),
    }, "nuxt")).toEqual([])
    for (const source of [
      'import { type EnvAccessContext, resolveServerEnv } from "vite-hub/env/server"',
      'export { type EnvAccessContext, resolveServerEnv } from "vite-hub/env/server"',
      'import "vite-hub/env/server"',
      'export * from "vite-hub/env/server"',
    ]) {
      expect(await codes(noServerImportsInClient, { "app/utils/mail.ts": source }, "nuxt")).toEqual(["VHUB0002"])
    }
  })

  it("reports server-only package roots without a server segment", async () => {
    expect(await codes(noServerImportsInClient, {
      "app/pages/index.vue": [
        "<script setup lang=\"ts\">",
        'import { kv } from "vite-hub/kv"',
        'import { runAgent } from "vite-hub/agent"',
        'import { useQueue } from "@vite-hub/queue"',
        'import { useSandboxTask } from "vite-hub/sandbox/task"',
        "</script>",
      ].join("\n"),
    }, "nuxt")).toEqual(["VHUB0002", "VHUB0002", "VHUB0002", "VHUB0002"])
  })

  it("accepts browser entries of server primitives", async () => {
    expect(await codes(noServerImportsInClient, {
      "app/pages/index.vue": [
        "<script setup lang=\"ts\">",
        'import { useAgent } from "vite-hub/agent/vue"',
        'import { useChat } from "vite-hub/agent/react"',
        'import { useAgentInvocations } from "vite-hub/agent/svelte"',
        'import { useUpload } from "vite-hub/blob/vue"',
        'import { useRealtimeTiptap } from "vite-hub/realtime/vue"',
        'import { useUpload as useBlobUpload } from "vite-hub/blob/client"',
        "</script>",
      ].join("\n"),
    }, "nuxt")).toEqual([])
  })

  it("accepts server files, type imports, and client paths", async () => {
    expect(await codes(noServerImportsInClient, {
      "server/api/env.get.ts": "import { useServerEnv } from \"#vitehub/env/server\"\nexport default () => useServerEnv()\n",
      "src/App.vue": "<script setup lang=\"ts\">\nimport type { EmailMessage } from \"vite-hub/email\"\nimport { useUpload } from \"vite-hub/blob/vue\"\nimport { usePublicEnv } from \"#vitehub/env/public\"\ndefineProps<{ email?: EmailMessage }>()\nconst upload = useUpload()\nconst env = usePublicEnv()\n</script>\n<template><div>{{ upload }} {{ env }}</div></template>\n",
    })).toEqual([])
    expect(await codes(noServerImportsInClient, {
      "app/plugins/env.server.ts": "import { useServerEnv } from \"#vitehub/env/server\"\nexport default () => useServerEnv()\n",
    }, "nuxt")).toEqual([])
  })
})

describe("vitehub/destructure-result-tuples", () => {
  it("reports KV and Blob results used as values", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/settings.get.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "import { blob as files } from \"@vite-hub/blob\"",
        "const reports = files.store(\"reports\")",
        "export default async () => {",
        "  const settings = await kv.get(\"settings\")",
        "  if (await kv.has(\"flag\")) return settings",
        "  const size = (await reports.head(\"a.txt\")).size",
        "  return !(await kv.store(\"cache\").has(\"key\")) && size",
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0003", "VHUB0003", "VHUB0003", "VHUB0003"])
  })

  it("reports Browser and Sandbox Task results used as values", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/render.post.ts": [
        'import { useBrowser } from "vite-hub/browser"',
        'import { useSandboxTask } from "vite-hub/sandbox/task"',
        "export default async () => {",
        '  const html = await useBrowser().content("https://example.com")',
        '  const notes = await useSandboxTask("release-notes").run({})',
        '  return { html, notes, page: await useBrowser("page-html").run({ url: "https://example.com" }) }',
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0003", "VHUB0003", "VHUB0003"])
  })

  it("reports Auth event, i18n save, and gateway ask results used as values", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/audit.get.ts": [
        'import { aggregateAuthEvents, listAuthEvents } from "vite-hub/auth/server"',
        'import { listAuthEvents as listConsoleEvents } from "@vite-hub/auth/runtime/console"',
        'import { useTranslations } from "vite-hub/i18n/server"',
        'import { ask, askWithModel, typesafe } from "vite-hub/gateways"',
        "const gateway = typesafe()",
        "export default async () => {",
        '  const page = await listAuthEvents({ limit: 50 })',
        '  const totals = await aggregateAuthEvents({ groupBy: "type" })',
        "  const consolePage = await listConsoleEvents({})",
        "  const translations = useTranslations()",
        '  await translations.save({ locale: "es", source: "Hi", translation: "Hola" })',
        '  const records = await useTranslations().list("es")',
        '  const answers = await gateway.ask("text", { kind: ask.if("Is it?") })',
        '  if (await askWithModel(model).ask("text", {})) return',
        "  return { page, totals, consolePage, records, answers }",
        "}",
      ].join("\n"),
    })).toEqual(Array(7).fill("VHUB0003"))
  })

  it("accepts the tuple form of Auth event, i18n save, and gateway ask results", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/audit.get.ts": [
        'import { listAuthEvents } from "vite-hub/auth/server"',
        'import { ask, typesafe } from "vite-hub/gateways"',
        "export default async () => {",
        '  const [pageError, page] = await listAuthEvents({ limit: 50 })',
        "  if (pageError) throw pageError",
        '  const [saveError] = await useTranslations().save({ locale: "es", source: "Hi", translation: "Hola" })',
        "  if (saveError) throw saveError",
        '  const [askError, answers] = await typesafe().ask("text", { kind: ask.if("Is it?") })',
        "  if (askError) throw askError",
        '  const [, other] = await ask("prompt", { model })',
        "  return { page, answers, other }",
        "}",
      ].join("\n"),
    }, "nuxt")).toEqual([])
  })

  it.each([
    ["default", "", ".nuxt", {}],
    ["template literal", "typesDir: `.types`,", ".types", {}],
    ["empty typesDir", 'typesDir: "", buildDir: ".build",', ".build", {}],
    ["production prepare", '$production: { typesDir: ".types" },', ".types", {}],
    ["referenced output", "typesDir: '.other',", ".types", {
      "tsconfig.json": '{ "references": [{ "path": "./.types/tsconfig.server.json", }], }',
      ".other/types/server-imports.mjs": "export { kv } from 'vite-hub/kv';\n",
    }],
  ])("uses Nuxt's resolved server imports: %s", async (_, options, directory, extraFiles) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      dependencies: { "vite-hub": "*" },
      extensions: [vitehubDoctorExtension],
      run: { rules: destructureResultTuples.meta.id },
      files: {
        ...extraFiles,
        "nuxt.config.ts": `export default defineNuxtConfig({ ${options} experimental: { nitroAutoImports: true } })`,
        [`${directory}/types/server-imports.mjs`]: "export { kv } from '../../server/utils/kv';\nexport { 'kv' as hubKV } from 'vite-hub/kv';\nexport * as storage from 'vite-hub/kv';\n",
        "server/utils/kv.ts": "export const kv = { async set() { return 'app-kv' } }\n",
        "server/api/local.get.ts": "export default async () => ({ value: await kv.set() })\n",
        "server/api/explicit.post.ts": 'import { kv } from "vite-hub/kv"\nexport default async () => { await kv.set("key", "value") }\n',
        "server/api/alias.post.ts": 'export default async () => { await hubKV.set("key", "value") }\n',
        "server/api/namespace.post.ts": 'export default async () => { await storage.kv.set("key", "value") }\n',
      },
    })
    const files = result.diagnostics.filter(diagnostic => diagnostic.code === "VHUB0003")
      .map(diagnostic => relative(result.root, diagnostic.file).replaceAll("\\", "/")).sort()
    expect(files).toEqual([
      "server/api/alias.post.ts",
      "server/api/explicit.post.ts",
      "server/api/namespace.post.ts",
    ])
  })

  it.each([
    ["no switch", "export default defineNuxtConfig({})\n", []],
    ["experimental.nitroAutoImports", nuxtServerAutoImportsConfig, ["VHUB0003"]],
    ["nitroLegacy: true", "export default defineNuxtConfig({ nitroLegacy: true })\n", ["VHUB0003"]],
    ["nitroLegacy without imports: false", "export default defineNuxtConfig({ nitroLegacy: { h3: false } })\n", ["VHUB0003"]],
    ["nitroLegacy with imports: false", "export default defineNuxtConfig({ nitroLegacy: { imports: false } })\n", []],
    ["comments and unrelated properties", "export default defineNuxtConfig({ /* nitroLegacy: true */ runtimeConfig: { nitroAutoImports: true } })", []],
    ["Nuxt opt-out", "export default defineNuxtConfig({ nitroLegacy: true, imports: { autoImport: false } })", []],
    ["Nitro opt-out", "export default defineNuxtConfig({ nitroLegacy: true, nitro: { imports: false } })", []],
    ["Nitro autoImport opt-out", "export default defineNuxtConfig({ nitroLegacy: true, nitro: { imports: { autoImport: false } } })", []],
    ["unresolved spread", "export default defineNuxtConfig({ nitroLegacy: true, ...settings })", []],
  ])("follows Nuxt server auto-imports in the Nuxt config: %s", async (_, config, expected) => {
    expect(await projectCodes(destructureResultTuples, {
      "nuxt.config.ts": config,
      "server/api/settings.get.ts": "export default async () => {\n  const settings = await kv.get(\"settings\")\n  return settings\n}\n",
    }, "nuxt")).toEqual(expected)
  })

  it.each([false, true])("reads a Nuxt layer default unless the app overrides it (%s)", async (override) => {
    expect(await projectCodes(destructureResultTuples, {
      "nuxt.config.ts": `export default defineNuxtConfig({ extends: './base'${override ? ", experimental: { nitroAutoImports: false }" : ""} })`,
      "base/nuxt.config.ts": nuxtServerAutoImportsConfig,
      "server/api/settings.get.ts": "export default async () => {\n  const settings = await kv.get('settings')\n  return settings\n}\n",
    }, "nuxt")).toEqual(override ? [] : ["VHUB0003"])
  })

  it("follows every ViteHub server auto-import in Nuxt server files", async () => {
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/welcome.post.ts": "export default async () => {\n  const sent = await useQueue(\"welcome\").send({ id: \"1\" })\n  return sent\n}\n",
    })).toEqual(["VHUB0003"])
  })

  it("resolves I18n server auto-imports to their public exports", async () => {
    const references: ViteHubReference[] = []
    const rule = createRule({
      meta: { id: "test/i18n-auto-imports", title: "Resolve I18n helpers", category: "correctness", severity: "warn", requires: { script: true } },
      create(ctx) {
        const r = resolver(ctx)
        return {
          CallExpression(node) {
            const reference = r.callee(node)
            if (reference) references.push(reference)
          },
        }
      },
    })
    await runProjectFixture({
      rules: [rule],
      extensions: [vitehubDoctorExtension],
      framework: "nuxt",
      dependencies: { "vite-hub": "*" },
      files: {
        "nuxt.config.ts": nuxtServerAutoImportsConfig,
        "server/api/translations.get.ts": "export default event => ({ i18n: getRequestI18n(event), translations: useTranslations() })",
      },
    })
    expect(references).toEqual([
      { module: "i18n/server", name: "getRequestI18n", path: [] },
      { module: "i18n/server", name: "useTranslations", path: [] },
    ])
  })

  it.each([
    'const arrow = async ({ kv }, ...blob) => { const value = await kv.get("x"); const other = await blob.get("x") }',
    'async function caught() { try {} catch (kv) { const value = await kv.get("x") } }',
    'async function destructured() { const { nested: { kv }, blob = {} } = local; const value = await kv.get("x"); const other = await blob.get("x") }',
    'async function array() { const [kv] = local; const value = await kv.get("x") }',
    'async function hoisted() { const value = await kv.get("x"); if (true) { var kv = local } }',
    'async function declared() { const value = await kv.get("x"); function kv() {} }',
    'async function classBinding() { class kv {}; const value = await kv.get("x") }',
    'async function later() { const value = await kv.get("x"); const kv = local }',
    'async function loop() { for (const kv of locals) { const value = await kv.get("x") } }',
  ])("limits Nuxt auto-import shadowing to the binding's scope: %s", async (source) => {
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/scopes.ts": source,
    })).toEqual([])
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/scopes.ts": [
        source,
        'async function sibling() { const siblingResult = await kv.get("x") }',
        'const outerResult = await blob.get("x")',
      ].join("\n"),
    })).toEqual(["VHUB0003", "VHUB0003"])
  })

  it.each([
    'namespace Local { const kv = local; const blob = local }',
    'namespace Local { var kv = local; var blob = local }',
    'namespace Local.Nested { const kv = local; const blob = local }',
    'declare module "local-storage" { const kv: unknown; const blob: unknown }',
  ])("keeps TypeScript module bindings inside their bodies: %s", async (source) => {
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/modules.ts": [
        source,
        'namespace Sibling { async function read() { const siblingKv = await kv.get("sibling"); const siblingBlob = await blob.get("sibling") } }',
        'const a = await kv.get("x")',
        'const b = await blob.get("x")',
      ].join("\n"),
    })).toEqual(Array(4).fill("VHUB0003"))
  })

  it("binds runtime namespace kv only in its enclosing scope", async () => {
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/namespaces.ts": [
        'namespace Local { namespace kv { export const x = 1 }; async function read() { const result = await kv.get("x") } }',
        'namespace Sibling { async function read() { const siblingResult = await kv.get("sibling") } }',
        'const outerResult = await kv.get("outer")',
      ].join("\n"),
    })).toEqual(["VHUB0003", "VHUB0003"])
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/namespaces.ts": 'namespace kv { export const x = 1 }; const result = await kv.get("x")',
    })).toEqual([])
  })

  it("preserves auto-imports across erased kv namespaces", async () => {
    for (const body of ["", "export interface X {}", "export type X = string", "interface X {} export { type X }", "export namespace Types { export interface X {} }", "export namespace Types.Deep { export type X = string }"]) {
      expect(await nuxtAutoImportCodes(destructureResultTuples, {
        "server/api/erased.ts": `namespace kv { ${body} }; const result = await kv.get("x")`,
      })).toEqual(["VHUB0003"])
    }
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/merged-types.ts": 'namespace kv { export interface X {} }; namespace kv { export type Y = string }; const result = await kv.get("x")',
    })).toEqual(["VHUB0003"])
  })

  it("distinguishes erased and exported namespace aliases for kv", async () => {
    for (const exported of [false, true]) {
      expect(await nuxtAutoImportCodes(destructureResultTuples, {
        "server/api/aliases.ts": `namespace Types { export const x = 1 }; namespace kv { ${exported ? "export " : ""}import X = Types }; const result = await kv.get("x")`,
      })).toEqual(exported ? [] : ["VHUB0003"])
    }
  })

  it("retains runtime bindings for nested and merged kv namespaces", async () => {
    for (const body of ["export namespace Values { export const x = 1 }", "export namespace Values.Deep { export const x = 1 }"]) {
      expect(await nuxtAutoImportCodes(destructureResultTuples, {
        "server/api/nested.ts": `namespace kv { ${body} }; const result = await kv.get("x")`,
      })).toEqual([])
    }
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/qualified.ts": 'namespace kv.Values { export const x = 1 }; const result = await kv.get("x")',
    })).toEqual([])
    for (const bodies of [["export interface X {}", "export const x = 1"], ["export const x = 1", "export interface X {}"]]) {
      expect(await nuxtAutoImportCodes(destructureResultTuples, {
        "server/api/merged.ts": `${bodies.map(body => `namespace kv { ${body} }`).join("; ")}; const result = await kv.get("x")`,
      })).toEqual([])
    }
  })

  it.each([
    'declare namespace kv { const x: number }',
    'declare module "kv" { const x: number }',
    'declare namespace Local { namespace kv { const x: number }; const result: typeof kv };',
  ])("does not bind ambient modules as runtime helpers: %s", async (source) => {
    expect(await nuxtAutoImportCodes(destructureResultTuples, {
      "server/api/ambient.ts": `${source}\nconst result = await kv.get("x")`,
    })).toEqual(["VHUB0003"])
  })

  it("resolves local helpers and stores within namespaces", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/modules.ts": [
        'import { kv as cache } from "vite-hub/kv"',
        'namespace Local { const kv = local; async function read() { const a = await kv.get("x") } }',
        'namespace Stores { const store = cache.store("cache"); async function read() { const a = await store.get("x") } }',
        'namespace Sibling { async function read() { const a = await store.get("x") } }',
      ].join("\n"),
    }, "nuxt")).toEqual(["VHUB0003"])
  })

  it("resolves imported helpers and store handles by binding, not by name", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/imports.ts": [
        'import { kv as cache } from "vite-hub/kv"',
        'const store = cache.store("cache")',
        'async function shadow(cache, store) { const a = await cache.get("x"); const b = await store.get("x") }',
        'async function local() { const cache = localCache; const store = cache.store("local"); const value = await store.get("x") }',
        'async function nested() { const inner = store.store("nested"); const nestedResult = await inner.get("x") }',
        'async function scoped() { const scopedStore = cache.store("scoped"); const scopedResult = await scopedStore.get("x") }',
        'async function unrelated(scopedStore) { const value = await scopedStore.get("x") }',
        'const a = await cache.get("x")',
        'const b = await store.get("x")',
      ].join("\n"),
    })).toEqual(Array(4).fill("VHUB0003"))
  })

  it("accepts destructured, indexed, explicitly ignored, and unrelated results", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/settings.get.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "import { blob } from \"vite-hub/blob\"",
        "export default async () => {",
        "  const [error, settings] = await kv.get(\"settings\")",
        "  if (error) throw error",
        "  void await kv.set(\"seen\", true)",
        "  void kv.set(\"later\", true)",
        "  const missing = (await blob.head(\"a.txt\"))[0]",
        "  return { settings, missing }",
        "}",
      ].join("\n"),
      "server/api/other.get.ts": "const kv = new Map<string, string>()\nexport default async () => {\n  const value = await kv.get(\"a\")\n  return value\n}\n",
    })).toEqual([])
    expect(await codes(destructureResultTuples, {
      "server/api/settings.get.ts": "import { kv } from \"./local-kv.ts\"\nexport default async () => {\n  const settings = await kv.get(\"settings\")\n  return settings\n}\n",
      "server/api/local-kv.ts": "export const kv = new Map<string, string>()\n",
      "server/api/local-blob.get.ts": "const blob = new Map<string, string>()\nexport default async () => {\n  const value = await blob.get(\"a\")\n  return value\n}\n",
    }, "nuxt")).toEqual([])
  })
})

describe("vitehub/destructure-result-tuples beyond KV and Blob", () => {
  it("reports other Runtime Helpers that return tuples", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/send.post.ts": [
        'import { blob } from "vite-hub/blob"',
        'import { email } from "vite-hub/email"',
        'import { useQueue } from "vite-hub/queue"',
        'import { useChannel } from "vite-hub/channels/server"',
        'import { callMcpTool } from "vite-hub/agent/mcp"',
        'import { runAgent } from "vite-hub/agent"',
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useSchedule } from "vite-hub/schedule"',
        "import support from \"../agents/support\"",
        "export async function send() {",
        '  const record = await blob.media.put("a.png", body)',
        '  const sent = await email.send({ to: "a@b.c" })',
        '  if (await useQueue("welcome").send({})) return',
        '  const delivery = await useChannel("alerts").send("hi", {})',
        '  const queue = useQueue("welcome")',
        "  const receipt = await queue.send({})",
        '  const awaited = await useQueue("welcome")',
        "  const late = await awaited.send({})",
        '  const batch = await useQueue("welcome").sendBatch([])',
        '  const tool = await callMcpTool({ connection: "crm" }, "search", {})',
        '  const answer = await runAgent(support, { prompt: "hi" })',
        '  const run = await useWorkflow("onboard").start({})',
        '  await useWorkflow("onboard").cancel("run-1")',
        '  if ((await useWorkflow("onboard").get("run-1")).status) return',
        '  const signal = await useWorkflow("onboard").resume("run-1")',
        '  const report = await useSchedule("report").run()',
        "  return { record, sent, delivery, receipt, late, batch, tool, answer, run, signal, report }",
        "}",
      ].join("\n"),
    })).toEqual(Array(14).fill("VHUB0003"))
  })

  it("reports tuples compared, iterated, interpolated, or returned from a route handler", async () => {
    expect(await codes(destructureResultTuples, {
      "server/api/files/[...path].get.ts": [
        'import { kv } from "vite-hub/kv"',
        'import { blob } from "vite-hub/blob"',
        "export default defineEventHandler(async (event) => {",
        '  if ((await kv.get("a")) === null) return',
        '  for (const key of await kv.list()) console.log(key)',
        '  console.log(`${await kv.get("b")}`)',
        '  return blob.get("a.txt")',
        "})",
      ].join("\n"),
    })).toEqual(Array(4).fill("VHUB0003"))
  })

  it("accepts error-only patterns and tuples passed on from helpers", async () => {
    expect(await codes(destructureResultTuples, {
      "server/utils/settings.ts": [
        'import { kv } from "vite-hub/kv"',
        'import { runAgent } from "vite-hub/agent"',
        "export default defineEventHandler(async () => {",
        '  const result = await kv.get("settings")',
        "  if (result[0]) throw result[0]",
        "  const stored = await kv.get(\"other\")",
        "  const [error, other] = stored",
        "  return { settings: result[1], other, error }",
        "})",
        "export async function clear() {",
        '  const [error] = await kv.delete("settings")',
        "  if (error) throw error",
        "}",
        "export async function readSettings() {",
        '  return await kv.get("settings")',
        "}",
        "export async function ask(agent, ctx) {",
        '  return await runAgent(agent, { prompt: "hi" }, { runtimeContext: ctx })',
        "}",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/destructure-result-tuples dropped results", () => {
  it("reports Results that a statement drops", async () => {
    expect(await codes(destructureResultTuples, {
      "server/utils/dispatch.ts": [
        'import { kv } from "vite-hub/kv"',
        'import { blob } from "vite-hub/blob"',
        'import { email } from "vite-hub/email"',
        'import { useQueue } from "vite-hub/queue"',
        'import { useChannel } from "vite-hub/channels/server"',
        'import { callMcpTool } from "vite-hub/agent/mcp"',
        'import { cancelChannelTask, enqueueChannelTask } from "vite-hub/agent/server"',
        "export async function dispatch() {",
        '  await useQueue("sync").send({ id: 1 })',
        '  await kv.set("state", { id: 1 })',
        '  await email.send({ to: "a@b.c" })',
        '  await blob.put("a.txt", "a")',
        '  await blob.media.remove("a.png")',
        '  await callMcpTool({ connection: "crm" }, "search", {})',
        '  await enqueueChannelTask("airtable", "close", { data: {} })',
        '  await cancelChannelTask("airtable", "close", { key: "pair" })',
        '  kv.delete("state")',
        "}",
      ].join("\n"),
      "server/utils/welcome.ts": 'import { useQueue } from "vite-hub/queue"\nexport async function welcome() {\n  const queue = useQueue("welcome")\n  await queue.send({})\n}\n',
      "server/utils/alert.ts": 'import { useChannel } from "vite-hub/channels/server"\nexport async function alert() {\n  await useChannel("alerts").send("hi", { connector: "log" })\n}\n',
    })).toEqual(Array(11).fill("VHUB0003"))
  })

  it("names the operation and the way to ignore a failure on purpose", async () => {
    const result = await runRuleFixture({
      files: { "server/utils/dispatch.ts": 'import { useQueue } from "vite-hub/queue"\nexport async function dispatchSync(id) {\n  await useQueue("sync").send({ id })\n}\n' },
      framework: "vite",
      rule: destructureResultTuples,
    })
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: "VHUB0003",
      diagnostic: expect.objectContaining({
        fix: "Read the error: `const [error] = await send(...)`, then `if (error) throw error`. To ignore a failure on purpose, write `void await send(...)`.",
      }),
      message: "`send()` returns an `[error, value]` tuple and does not throw on failures. This statement drops the tuple, so a failure is silent.",
    })])
  })

  it("reports the dropped Results of Finance and formula-100", async () => {
    expect(await codes(destructureResultTuples, {
      "server/dispatch/queue.ts": [
        'import { useQueue } from "vite-hub/queue"',
        "export async function dispatchSync(connectionId: string, trigger: SyncTrigger) {",
        '  await useQueue("sync").send({ connectionId, trigger })',
        "}",
      ].join("\n"),
      "server/utils/connections.ts": [
        'import { kv } from "vite-hub/kv"',
        "export async function startBankLink(event: H3Event, who: Member, row: ConnectionRow) {",
        '  const state = crypto.randomUUID().replace(/-/g, "")',
        "  await kv.set(`eb-state:${state}`, { connectionId: row.id, userId: who.userId, at: Date.now() } satisfies LinkState)",
        "  return state",
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0003", "VHUB0003"])
    expect(await codes(destructureResultTuples, {
      "server/utils/learner-emails.ts": [
        "import { email } from 'vite-hub/email'",
        "async function send(to: string, subject: string, html: string, idempotencyKey?: string) {",
        "  await email.send({ from: sender, to, subject, html, idempotencyKey })",
        "}",
      ].join("\n"),
      "server/queues/daily-lessons.ts": [
        "import { defineQueue, useQueue } from 'vite-hub/queue'",
        "async function enqueueNext(subscriber: Subscriber) {",
        "  if (!subscriber.next_lesson_day || !subscriber.next_send_at)",
        "    return",
        "  await useQueue('daily-lessons').send({ day: subscriber.next_lesson_day, email: subscriber.email }, { delay: '1m' })",
        "}",
      ].join("\n"),
    }, "nuxt")).toEqual(["VHUB0003", "VHUB0003"])
  })
})

describe("vitehub/destructure-result-tuples outside route files", () => {
  it("accepts a default-exported helper that returns the tuple", async () => {
    expect(await codes(destructureResultTuples, {
      "server/utils/read-settings.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
    })).toEqual([])
    expect(await codes(destructureResultTuples, {
      "server/api/settings.get.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
    })).toEqual(["VHUB0003"])
    expect(await codes(destructureResultTuples, {
      "src/api/client.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
    })).toEqual([])
  })
})

describe("route handlers in a custom Nuxt server directory", () => {
  it("treats the default export under the configured serverDir as a route handler", async () => {
    expect(await projectCodes(destructureResultTuples, {
      "nuxt.config.ts": 'export default defineNuxtConfig({ serverDir: "backend" })\n',
      "backend/api/settings.get.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
      "src/api/client.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
      "server/api/inactive.get.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
      "src/server/api/nested.get.ts": 'import { kv } from "vite-hub/kv"\nexport default async function readSettings() { return await kv.get("settings") }\n',
    }, "nuxt")).toEqual(["VHUB0003"])
  })
})

describe("ViteHub Project Inventory", () => {
  async function project(files: Record<string, string>) {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const root = await mkdtemp(join(tmpdir(), "vitehub-doctor-inventory-"))
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(root, file, ".."), { recursive: true })
      await writeFile(join(root, file), text)
    }
    return root
  }

  it("lists numbered Workflow step files without failing discovery", async () => {
    const { rm } = await import("node:fs/promises")
    const { viteHubInventoryContributor } = await import("../src/doctor/inventory.ts")
    const root = await project({
      "server/workflows/import/index.ts": "export default 1\n",
      "server/workflows/import/01.read.ts": "export default async function () {}\n",
      "server/workflows/import/02-write.ts": "export default async function () {}\n",
    })
    try {
      const inventory = await viteHubInventoryContributor.contribute({ root, framework: "vite", ssr: false, vueVersion: "", isMonorepo: false })
      expect(inventory).toMatchObject({ workflowStepFiles: [{ name: "import", files: ["server/workflows/import/01.read.ts", "server/workflows/import/02-write.ts"] }] })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("keeps the Workflows of a folder that has no index file", async () => {
    const { rm } = await import("node:fs/promises")
    const { viteHubInventoryContributor } = await import("../src/doctor/inventory.ts")
    const root = await project({
      "server/workflows/onboard.ts": "export default 1\n",
      "server/workflows/import/helpers.ts": "export default async function () {}\n",
    })
    try {
      const inventory = await viteHubInventoryContributor.contribute({ root, framework: "vite", ssr: false, vueVersion: "", isMonorepo: false })
      expect(inventory).toMatchObject({ definitions: { workflow: expect.arrayContaining([expect.objectContaining({ name: "onboard" }), expect.objectContaining({ name: "import/helpers" })]) } })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("keeps the app server directory when the resolved layers omit the app", async () => {
    const { rm } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { viteHubInventoryContributor } = await import("../src/doctor/inventory.ts")
    const root = await project({
      "app-root/server/queues/welcome.ts": "export default 1\n",
      "shared-layer/server/queues/digest.ts": "export default 1\n",
    })
    const appRoot = join(root, "app-root")
    try {
      const inventory = await viteHubInventoryContributor.contribute({
        root: appRoot, framework: "nuxt", ssr: true, vueVersion: "", isMonorepo: false,
        nuxt: {
          version: "4.0.0", appDir: join(appRoot, "app"), appRoots: [], autoImportEnabled: true, autoImportsAuthoritative: false,
          autoImports: new Map(), components: new Map(), serverDirs: { api: [], routes: [], middleware: [], plugins: [] },
          layers: [{ root: join(root, "shared-layer"), priority: 1 }],
        },
      })
      expect(inventory).toMatchObject({ definitions: { queue: [
        { name: "digest", file: "../shared-layer/server/queues/digest.ts" },
        { name: "welcome", file: "server/queues/welcome.ts" },
      ] } })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("uses the server directories of the Nuxt layers that Doctor resolves", async () => {
    const { rm } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { viteHubInventoryContributor } = await import("../src/doctor/inventory.ts")
    const root = await project({
      "app-root/backend/queues/welcome.ts": "export default 1\n",
      "app-root/layers/unused/server/queues/stale.ts": "export default 1\n",
      "shared-layer/server/queues/digest.ts": "export default 1\n",
    })
    const appRoot = join(root, "app-root")
    try {
      const inventory = await viteHubInventoryContributor.contribute({
        root: appRoot, framework: "nuxt", ssr: true, vueVersion: "", isMonorepo: false,
        nuxt: {
          version: "4.0.0", appDir: join(appRoot, "app"), appRoots: [], autoImportEnabled: true, autoImportsAuthoritative: false,
          autoImports: new Map(), components: new Map(), serverDirs: { api: [], routes: [], middleware: [], plugins: [] },
          layers: [
            { root: join(root, "shared-layer"), priority: 1 },
            { root: appRoot, serverDir: join(appRoot, "backend"), priority: 2 },
          ],
        },
      })
      expect(inventory).toMatchObject({ definitions: { queue: [
        { name: "digest", file: "../shared-layer/server/queues/digest.ts" },
        { name: "welcome", file: "backend/queues/welcome.ts" },
      ] } })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("lists Definitions with the discovery of each owner package", async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const { viteHubInventoryContributor } = await import("../src/doctor/inventory.ts")
    const root = await mkdtemp(join(tmpdir(), "vitehub-doctor-inventory-"))
    try {
      const files: Record<string, string> = {
        "server/queues/welcome-email.ts": "export default 1\n",
        "server/workflows/onboard.ts": "export default 1\n",
        "server/agents/support.ts": "export default 1\n",
        "layers/base/server/queues/digest.ts": "export default 1\n",
        ".vitehub/env/description.mjs": `export function describeServerEnv() { return JSON.parse(${JSON.stringify(JSON.stringify({ entries: [
          { path: "env.server.github.token", source: "env", secret: true, required: true, hasDefault: false },
          { path: "env.server.dryRun", source: "env", secret: false, required: false, hasDefault: true },
          { path: "env.server.crm", source: "provider", secret: true, required: true, hasDefault: false },
        ] }))}); }\n`,
      }
      for (const [file, text] of Object.entries(files)) {
        await mkdir(join(root, file, ".."), { recursive: true })
        await writeFile(join(root, file), text)
      }
      const inventory = await viteHubInventoryContributor.contribute({ root, framework: "nuxt", ssr: false, vueVersion: "", isMonorepo: false })
      expect(inventory).toMatchObject({
        definitions: {
          queue: expect.arrayContaining([{ name: "welcome-email", file: "server/queues/welcome-email.ts" }, { name: "digest", file: "layers/base/server/queues/digest.ts" }]),
          workflow: expect.arrayContaining([{ name: "onboard", file: "server/workflows/onboard.ts" }]),
          agent: [{ name: "support", file: "server/agents/support.ts" }],
        },
        env: { secret: ["github.token", "crm"], provider: ["crm"] },
      })
      const plain = join(root, "plain")
      await mkdir(join(plain, "server/queues"), { recursive: true })
      await writeFile(join(plain, "layers"), "not a directory\n")
      await writeFile(join(plain, "server/queues/welcome.ts"), "export default 1\n")
      await expect(viteHubInventoryContributor.contribute({ root: plain, framework: "vite", ssr: false, vueVersion: "", isMonorepo: false }))
        .resolves.toMatchObject({ definitions: { queue: [{ name: "welcome", file: "server/queues/welcome.ts" }] } })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe("ViteHub Doctor Extension", () => {
  it("links each diagnostic to its documentation", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      extensions: [vitehubDoctorExtension],
      dependencies: { "vite-hub": "*" },
      files: {
        "src/App.vue": "<script setup lang=\"ts\">\nimport { useServerEnv } from \"vite-hub/env\"\nconst env = useServerEnv()\n</script>\n<template><div>{{ env }}</div></template>\n",
        "server/api/a.ts": "import { kv } from \"vite-hub/_internal/kv\"\nexport default async () => (await kv.get(\"a\")).value\n",
      },
    })
    const found = result.diagnostics
      .filter(diagnostic => diagnostic.code.startsWith("VHUB"))
      .map(diagnostic => [diagnostic.code, diagnostic.docs])
      .sort()
    expect(found).toEqual([
      ["VHUB0001", "https://vitehub.dev/docs/reference/doctor-rules#vhub0001"],
      ["VHUB0002", "https://vitehub.dev/docs/reference/doctor-rules#vhub0002"],
    ])
  })

  it("is exposed by the Vite plugin as a lazy Doctor Extension", async () => {
    const api = doctorPluginApi(vitehub({ host: "node" }))
    expect(api?.extensions).toHaveLength(1)
    const [load] = api?.extensions ?? []
    if (typeof load !== "function") throw new TypeError("Expected a lazy Doctor Extension loader.")
    const loaded = await load()
    expect("default" in loaded ? loaded.default : loaded).toBe(vitehubDoctorExtension)
  })

  it("caches valid inventories and falls back to an empty inventory on missing or invalid inputs", async () => {
    const seen: unknown[] = []
    const valid = { definitions: { queue: [{ name: "emails", file: "server/queues/emails.ts" }] }, serverDirs: ["server"] }
    const probe = createRule({
      meta: { id: "test/inventory-cache", title: "Inventory cache probe", category: "correctness", severity: "info", requires: { script: true } },
      create(ctx) {
        const makeCtx = (inventory: Record<string, unknown> | undefined) => ({
          ...ctx,
          project: { ...ctx.project, inventory },
        })
        seen.push(
          viteHubInventory(makeCtx(undefined)),
          viteHubInventory(makeCtx({ [inventoryName]: null })),
          viteHubInventory(makeCtx({ [inventoryName]: "invalid" })),
          viteHubInventory(makeCtx({ [inventoryName]: { definitions: "not-a-record" } })),
        )
        const validCtx = makeCtx({ [inventoryName]: valid })
        seen.push(viteHubInventory(validCtx), viteHubInventory(validCtx))
      },
    })
    await runRuleFixture({ rule: probe, framework: "vite", files: { "server/api/a.ts": "export default 1\n" } })
    expect(seen.slice(0, 4)).toEqual([{ definitions: {} }, { definitions: {} }, { definitions: {} }, { definitions: {} }])
    expect(seen[4]).toBe(valid)
    expect(seen[5]).toBe(valid)
  })
})
