import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, describe, expect, it } from "vitest"

import { createDocsManifest } from "../src/manifest.ts"
import {
  docsIndexedPages,
  docsManifestPages,
  docsPageNavigation,
  docsPanelGroupWindow,
  docsPanelOf,
  docsPanelPages,
  docsPanelSearchSections,
  docsPanelSidebarGroups,
  docsRailTarget,
  docsRawSectionLinks,
  docsSectionPanels,
  docsSidebarGroups,
  findDocsPage,
  loadDocsPanels,
} from "../src/navigation.ts"
import { docsAppManifest } from "../src/manifest.ts"
import { docsPageResponse } from "../src/page.ts"
import { writeFilesSync } from "./support/temp.ts"

import type { DocsDocument } from "../src/markdown.ts"

const files: Record<string, string> = {
  "docs/queue/.navigation.yml": "title: Queue\norder: 1\n",
  "docs/queue/index.md": "---\ntitle: Queue\nnavigation.panel: true\n---\nQueue.\n",
  "docs/queue/configure.md": "---\ntitle: Configure\nnavigation.order: 1\n---\nConfigure.\n",
  "docs/queue/diagnostics/index.md": "---\ntitle: Diagnostics\nnavigation.panel: true\nnavigation.order: 9\n---\nEvery Queue code.\n",
  "docs/queue/diagnostics/queue_disabled.md": "---\ntitle: QUEUE_DISABLED\nnavigation.group: Configuration errors\nseo.index: false\n---\nDisabled.\n",
  "docs/queue/diagnostics/queue_missing_region.md": "---\ntitle: QUEUE_MISSING_REGION\nnavigation.group: Configuration errors\nseo.index: false\n---\nRegion.\n",
  "docs/queue/diagnostics/queue_provider_failed.md": "---\ntitle: QUEUE_PROVIDER_FAILED\nnavigation.group: Runtime errors\n---\nProvider.\n",
  "docs/kv/.navigation.yml": "title: KV\norder: 2\n",
  "docs/kv/index.md": "---\ntitle: KV\n---\nKV.\n",
  "docs/kv/diagnostics/index.md": "---\ntitle: Diagnostics\nnavigation.panel: true\n---\nEvery KV code.\n",
  "docs/kv/diagnostics/kv_invalid_cursor.md": "---\ntitle: KV_INVALID_CURSOR\nseo.index: false\n---\nCursor.\n",
  "docs/blob/.navigation.yml": "title: Blob\norder: 3\n",
  "docs/blob/index.md": "---\ntitle: Blob\n---\nBlob.\n",
}

const dir = mkdtempSync(join(tmpdir(), "vh-docs-panel-"))
writeFilesSync(dir, files)
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const manifest = await createDocsManifest({ dir, base: "/docs" })

function section(id: string) {
  const found = manifest.sections.find(candidate => candidate.id === id)
  if (!found) throw new Error(`Missing fixture section ${id}`)
  return found
}

function page(path: string) {
  const found = docsManifestPages(manifest).find(candidate => candidate.path === path)
  if (!found) throw new Error(`Missing fixture page ${path}`)
  return found
}

describe("docs panels", () => {
  it("opens a panel only on the Overview of a folder below the section", () => {
    expect(page("/docs/queue/diagnostics").panel).toBe(true)
    expect(page("/docs/queue").panel).toBeUndefined()
    expect(page("/docs/queue/diagnostics/queue_disabled").panel).toBeUndefined()
  })

  it("keeps the pages of a panel out of the section sidebar and links to the panel once", () => {
    const queue = section("queue")
    expect(docsSidebarGroups(queue).flatMap(group => group.pages.map(candidate => candidate.path))).toEqual(["/docs/queue", "/docs/queue/configure"])
    expect(docsSectionPanels(queue).map(entry => [entry.page.path, entry.count])).toEqual([["/docs/queue/diagnostics", 3]])
    expect(docsSectionPanels(section("blob"))).toEqual([])
  })

  it("finds the panel of a page, and its Overview belongs to it", () => {
    const queue = section("queue")
    expect(docsPanelOf(queue, page("/docs/queue/diagnostics/queue_disabled"))?.path).toBe("/docs/queue/diagnostics")
    expect(docsPanelOf(queue, page("/docs/queue/diagnostics"))?.path).toBe("/docs/queue/diagnostics")
    expect(docsPanelOf(queue, page("/docs/queue/configure"))).toBeNull()
    expect(docsPanelPages(queue, null).map(candidate => candidate.id)).toEqual(["index", "configure"])
  })

  it("groups the pages of a panel without its Overview, and every labeled group folds", () => {
    const queue = section("queue")
    const groups = docsPanelSidebarGroups(queue, page("/docs/queue/diagnostics"))
    expect(groups.map(group => [group.label, group.fold, group.pages.map(candidate => candidate.title)])).toEqual([
      ["Configuration errors", true, ["QUEUE_DISABLED", "QUEUE_MISSING_REGION"]],
      [null, false, ["QUEUE_PROVIDER_FAILED"]],
    ])
  })

  it("keeps the reader in the same panel when the rail opens another section", () => {
    const diagnostics = page("/docs/queue/diagnostics/queue_disabled")
    const panel = docsPanelOf(section("queue"), diagnostics)
    expect(docsRailTarget(section("kv"), panel)).toBe("/docs/kv/diagnostics")
    expect(docsRailTarget(section("blob"), panel)).toBe("/docs/blob")
    expect(docsRailTarget(section("kv"), null)).toBe("/docs/kv")
  })

  it("moves previous and next inside the panel only", () => {
    const document: DocsDocument = { nodes: [], toc: [] }
    const queue = section("queue")
    const inPanel = docsPageResponse(manifest, { page: page("/docs/queue/diagnostics/queue_disabled"), section: queue }, document)
    expect([inPanel.prev?.path, inPanel.next?.path]).toEqual(["/docs/queue/diagnostics", "/docs/queue/diagnostics/queue_missing_region"])
    const outside = docsPageResponse(manifest, { page: page("/docs/queue/configure"), section: queue }, document)
    expect([outside.prev?.path, outside.next?.path]).toEqual(["/docs/queue", undefined])
  })

  it("keeps raw Markdown links inside the same panel as the page", () => {
    const site = "https://docs.example.com"
    const panel = docsRawSectionLinks(manifest, "/docs/queue/diagnostics/queue_disabled", site)
    expect(panel).toContain(`[QUEUE_DISABLED](${site}/raw/docs/queue/diagnostics/queue_disabled.md) (this page)`)
    expect(panel).toContain(`Next: [QUEUE_MISSING_REGION](${site}/raw/docs/queue/diagnostics/queue_missing_region.md)`)
    expect(panel).not.toContain("/raw/docs/queue/configure.md")
    const last = docsRawSectionLinks(manifest, "/docs/queue/diagnostics/queue_provider_failed", site)
    expect(last).toContain(`[Diagnostics](${site}/raw/docs/queue/diagnostics.md)`)
    expect(last).not.toContain("Next:")
    const outside = docsRawSectionLinks(manifest, "/docs/queue/configure", site)
    expect(outside).not.toContain("Next:")
  })
})

describe("pages that search engines do not index", () => {
  it("reads `seo.index: false` and leaves those pages out of the indexed pages", () => {
    expect(page("/docs/queue/diagnostics/queue_disabled").seo).toEqual({ index: false })
    const indexed = docsIndexedPages(manifest).map(candidate => candidate.path)
    expect(indexed).toContain("/docs/queue/diagnostics")
    expect(indexed).toContain("/docs/queue/diagnostics/queue_provider_failed")
    expect(indexed).not.toContain("/docs/queue/diagnostics/queue_disabled")
    expect(indexed).not.toContain("/docs/kv/diagnostics/kv_invalid_cursor")
  })
})

describe("docsPanelGroupWindow", () => {
  const pages = Array.from({ length: 200 }, (_, index) => ({ path: `/docs/agents/diagnostics/agent_r${String(index).padStart(4, "0")}` }))

  it("renders the pages around the current one, and none in a group without it", () => {
    const around = docsPanelGroupWindow(pages, "/docs/agents/diagnostics/agent_r0100/")
    expect(around).toHaveLength(60)
    expect(around[0]?.path).toBe("/docs/agents/diagnostics/agent_r0070")
    expect(around.at(-1)?.path).toBe("/docs/agents/diagnostics/agent_r0129")
    expect(docsPanelGroupWindow(pages, "/docs/agents/diagnostics/agent_r0001").map(page => page.path)).toEqual(pages.slice(0, 60).map(page => page.path))
    expect(docsPanelGroupWindow(pages, "/docs/agents/diagnostics/agent_r0199").map(page => page.path)).toEqual(pages.slice(140).map(page => page.path))
    expect(docsPanelGroupWindow(pages, "/docs/kv")).toEqual([])
    expect(docsPanelGroupWindow(pages.slice(0, 10), "/docs/agents/diagnostics/agent_r0003")).toHaveLength(10)
  })

  it("invalidates the cached path index when loadDocsPanels adds panel pages dynamically", async () => {
    const { manifest: appManifest, panels } = docsAppManifest(manifest, { panels: true })
    const loaders = Object.fromEntries(panels.map(panel => [panel.path, async () => ({ default: panel.pages })]))
    expect(findDocsPage(appManifest, "/docs/queue")).not.toBeNull()
    expect(findDocsPage(appManifest, "/docs/queue/diagnostics/queue_disabled")).toBeNull()
    await loadDocsPanels(appManifest, "/docs/queue/diagnostics/queue_disabled", loaders)
    expect(findDocsPage(appManifest, "/docs/queue/diagnostics/queue_disabled")?.page.title).toBe("QUEUE_DISABLED")
    expect(findDocsPage(appManifest, "/docs/queue/diagnostics/queue_missing_region/")?.section?.id).toBe("queue")
  })
})

describe("docsSectionPanels", () => {
  const makePage = (id: string, extra: Partial<Parameters<typeof docsSectionPanels>[0]["pages"][number]> = {}) => ({
    id,
    path: `/docs/test/${id}`,
    title: id,
    sourceTitle: id,
    description: null,
    icon: null,
    layout: "article" as const,
    sidebar: true as const,
    toc: true,
    kind: null,
    group: null,
    navigation: true,
    order: 0,
    ...extra,
  })

  it("counts listed pages per top-level panel while excluding nested panels, hidden panels, and prefix lookalikes", () => {
    const pages = [
      makePage("index"),
      makePage("panel-1", { panel: true }),
      makePage("panel-1/a"),
      makePage("panel-1/b"),
      makePage("panel-1/hidden", { navigation: false }),
      makePage("panel-1/nested", { panel: true }),
      makePage("panel-1/nested/leaf"),
      makePage("panel-10", { panel: true }),
      makePage("panel-10/only"),
      makePage("hidden-panel", { panel: true, navigation: false }),
      makePage("hidden-panel/child"),
      makePage("hidden-panel/sub-panel", { panel: true }),
      makePage("hidden-panel/sub-panel/leaf"),
      makePage("preset", { panel: true, panelSize: 7 }),
      makePage("preset/ignored-because-panelSize"),
      makePage("preset-zero", { panel: true, panelSize: 0 }),
      makePage("preset-zero/ignored-too"),
      makePage("empty-panel", { panel: true }),
      makePage("empty-panel/unlisted", { navigation: false }),
    ]

    expect(docsSectionPanels({ pages }).map(entry => [entry.page.id, entry.count])).toEqual([
      ["panel-1", 2],
      ["panel-10", 1],
      ["preset", 7],
      ["preset-zero", 0],
      ["empty-panel", 0],
    ])
  })

  it("returns an empty list for sections with no panels", () => {
    expect(docsSectionPanels({ pages: [] })).toEqual([])
    expect(docsSectionPanels({ pages: [makePage("index"), makePage("guide")] })).toEqual([])
  })

  it("auto-invalidates manifest and section panel indexes when loadDocsPanels pushes pages or manifest mutates", async () => {
    const makeFullPage = (id: string, extra: Partial<Parameters<typeof docsSectionPanels>[0]["pages"][number]> = {}) => ({
      ...makePage(id, extra),
      file: `${id}.md`,
      keywords: [] as string[],
      tagline: null,
      eyebrow: null,
      credits: null,
    })
    const panelOverview = makeFullPage("diagnostics", { path: "/docs/test/diagnostics", panel: true })
    const loadedCode = makeFullPage("diagnostics/err_01", { path: "/docs/test/diagnostics/err_01" })
    const mutableSection = {
      id: "test",
      path: "/docs/test",
      title: "Test",
      description: null,
      icon: null,
      category: null,
      group: null,
      fold: false,
      related: [],
      order: 0,
      pages: [makeFullPage("index", { path: "/docs/test" }), panelOverview],
    }
    const mutableManifest = {
      base: "/docs",
      root: null as ReturnType<typeof makeFullPage> | null,
      sections: [mutableSection],
      pages: [] as ReturnType<typeof makeFullPage>[],
    }

    expect(findDocsPage(mutableManifest, "/docs/test/diagnostics/err_01")).toBeNull()
    expect(docsPanelPages(mutableSection, panelOverview).map(p => p.id)).toEqual(["diagnostics"])

    await loadDocsPanels(mutableManifest, "/docs/test/diagnostics/err_01", {
      "/docs/test/diagnostics": async () => ({ default: [loadedCode] }),
    })
    expect(findDocsPage(mutableManifest, "/docs/test/diagnostics/err_01")?.page).toBe(loadedCode)
    expect(docsPanelOf(mutableSection, loadedCode)).toBe(panelOverview)
    expect(docsPanelPages(mutableSection, panelOverview).map(p => p.id)).toEqual(["diagnostics", "diagnostics/err_01"])
    expect(docsPageNavigation({ page: loadedCode, section: mutableSection }).index).toBe(1)

    const standalone = makeFullPage("standalone", { path: "/standalone" })
    mutableManifest.pages.push(standalone)
    expect(findDocsPage(mutableManifest, "/standalone")).toEqual({ page: standalone, section: null })
    const rootPage = makeFullPage("index", { path: "/docs" })
    mutableManifest.root = rootPage
    expect(findDocsPage(mutableManifest, "/docs")).toEqual({ page: rootPage, section: null })

    const marked = docsPanelSearchSections(mutableManifest, [
      { id: "/docs/test/diagnostics", title: "Diagnostics", titles: [], level: 1, content: "" },
      { id: "/docs/test/diagnostics/err_01#fix", title: "Fix", titles: [], level: 2, content: "" },
      { id: "/docs/test/diagnostics-extra", title: "Extra", titles: [], level: 1, content: "" },
      { id: "/docs/test", title: "Test", titles: [], level: 1, content: "" },
    ])
    expect(marked.map(r => Boolean(r.panel))).toEqual([true, true, false, false])
  })
})
