import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { components as lazyBlocks } from "comark-ui/vue/lazy"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { describe, expect, it } from "vitest"
import * as vue from "vue"

import { comarkCssLinks, comarkCssTiers, type DocsComarkCssManifest } from "../runtime/app/utils/comark-css.ts"

const kitSource = readFileSync(resolve(import.meta.dirname, "../runtime/app/composables/kit-css.ts"), "utf8")

function runKitCss(enabled: boolean | (() => boolean)) {
  const { outputText } = transpileModule(kitSource, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const heads: Array<() => { link: Array<Record<string, string>> }> = []
  const exports: { useDocsKitCss?: (value?: boolean | (() => boolean)) => void } = {}
  runInNewContext(outputText, {
    exports,
    require: (id: string) => {
      if (id === "vue") return vue
      if (id === "#docs/kit-css") return { __esModule: true, default: "kit-0123456789.css" }
      if (id === "#imports") return {
        useHead: (input: () => { link: Array<Record<string, string>> }) => heads.push(input),
        useRuntimeConfig: () => ({ app: { baseURL: "/docs", cdnURL: "" } }),
      }
      throw new Error(`Unexpected composable import: ${id}`)
    },
  })
  exports.useDocsKitCss!(enabled)
  return heads[0]!().link
}

const splitManifest: DocsComarkCssManifest = {
  file: "comark-full.css",
  names: ["links", "code", "github", "zoom", "mermaid", "issues"],
  base: { file: "comark-base.css", names: ["links", "code", "github"] },
  extra: { file: "comark-extra.css", names: ["zoom", "mermaid", "issues"] },
}

const unsplitManifest: DocsComarkCssManifest = {
  file: "comark-0123456789.css",
  names: ["zoom", "mermaid", "issues"],
  base: null,
  extra: null,
}

describe("comark-ui lazy stylesheet loading", () => {
  it("loads no comark stylesheet for plain prose and CSS-less motion runtime nodes", () => {
    const tiers = comarkCssTiers(
      [["p", {}, "Hello"], ["h2", {}, "No anchor"], ["motion-runtime", {}]],
      {},
      lazyBlocks,
    )
    expect(tiers).toEqual({ base: false, extra: false })
    expect(comarkCssLinks("/docs", splitManifest, tiers)).toEqual([])
  })

  it("loads only the core tier for headings with anchors, code blocks, callouts, and tabs", () => {
    const tiers = comarkCssTiers(
      [["h2", { anchor: { label: "Intro" } }, "Intro"], ["pre", {}, "const x = 1"], ["github-callout", { type: "note" }, "Note"]],
      {},
      lazyBlocks,
    )
    expect(tiers).toEqual({ base: true, extra: false })
    expect(comarkCssLinks("/docs", splitManifest, tiers)).toEqual([{
      "key": "vh-docs-comark-base",
      "rel": "stylesheet",
      "href": "/docs/_docs/comark-base.css",
      "tagPriority": "low",
      "data-comark-links": "",
      "data-comark-code": "",
      "data-comark-github": "",
    }])
  })

  it("skips comark-code styles when pre is overridden by DocsCodePre", () => {
    const tiers = comarkCssTiers(
      [["p", {}, "Code"], ["pre", {}, "const x = 1"]],
      { Pre: {} },
      lazyBlocks,
    )
    expect(tiers).toEqual({ base: false, extra: false })
  })

  it("loads the extra tier for rich widgets and comark-html nodes", () => {
    const chartTiers = comarkCssTiers([["chart", {}]], {}, lazyBlocks)
    expect(chartTiers).toEqual({ base: false, extra: true })
    expect(comarkCssLinks("/docs", splitManifest, chartTiers)).toEqual([{
      "key": "vh-docs-comark-extra",
      "rel": "stylesheet",
      "href": "/docs/_docs/comark-extra.css",
      "tagPriority": "low",
      "data-comark-zoom": "",
      "data-comark-mermaid": "",
      "data-comark-issues": "",
    }])

    const htmlTiers = comarkCssTiers([["h2", { anchor: { label: "Diff" } }, "Diff"], ["comark-html", { block: "diff", html: "<div/>" }]], {}, lazyBlocks)
    expect(htmlTiers).toEqual({ base: true, extra: true })
    expect(comarkCssLinks("/docs", splitManifest, htmlTiers).map(link => link.href)).toEqual([
      "/docs/_docs/comark-base.css",
      "/docs/_docs/comark-extra.css",
    ])
  })

  it("falls back to the single stylesheet when the bundle is unsplit", () => {
    expect(comarkCssLinks("/docs", unsplitManifest, { base: true, extra: false })).toEqual([{
      "key": "vh-docs-comark",
      "rel": "stylesheet",
      "href": "/docs/_docs/comark-0123456789.css",
      "tagPriority": "low",
      "data-comark-zoom": "",
      "data-comark-mermaid": "",
      "data-comark-issues": "",
    }])
  })
})

describe("kit lazy stylesheet loading", () => {
  it("links the scoped kit stylesheet only when enabled", () => {
    expect(runKitCss(false)).toEqual([])
    expect(runKitCss(() => false)).toEqual([])
    expect(runKitCss(true)).toEqual([{
      key: "vh-docs-kit-css",
      rel: "stylesheet",
      href: "/docs/_docs/kit-0123456789.css",
    }])
    expect(runKitCss(() => true)).toEqual([{
      key: "vh-docs-kit-css",
      rel: "stylesheet",
      href: "/docs/_docs/kit-0123456789.css",
    }])
  })
})
