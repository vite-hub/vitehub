import type { DocsAppPage, DocsManifest, DocsSection } from "./types.ts"

interface ManifestPageLocation {
  sectionIndex: number
  pageIndex: number
}

interface ManifestPageIndex {
  root: DocsAppPage | null
  rootPath: string | null
  sections: readonly DocsSection<DocsAppPage>[] | null
  sectionCount: number
  sectionRefs: readonly DocsSection<DocsAppPage>[]
  sectionPages: readonly (readonly DocsAppPage[])[]
  sectionLengths: readonly number[]
  pages: readonly DocsAppPage[] | null
  pagesLength: number
  byPath: Map<string, ManifestPageLocation>
}

export interface SectionPanelIndex {
  length: number
  panelIndexById: Map<string, number>
  pageIndicesByPanelId: Map<string | null, number[]>
  navIndicesByPanelId: Map<string | null, number[]>
  navPositionByPanelId: Map<string | null, Map<string, number>>
}

const manifestPageIndexCache = new WeakMap<DocsManifest<DocsAppPage>, ManifestPageIndex>()
const sectionPanelIndexCache = new WeakMap<readonly DocsAppPage[], SectionPanelIndex>()

export function outerPanelId(panelIds: { has(key: string): boolean }, id: string): string | null {
  let slash = id.lastIndexOf("/")
  while (slash >= 0) {
    const prefix = id.slice(0, slash)
    if (panelIds.has(prefix)) return prefix
    if (slash === 0) break
    slash = id.lastIndexOf("/", slash - 1)
  }
  return null
}

export function ownerPanelId(panelIndexById: ReadonlyMap<string, number>, id: string): string | null {
  if (!panelIndexById.size) return null
  return panelIndexById.has(id) ? id : outerPanelId(panelIndexById, id)
}

function isManifestIndexValid<Page extends DocsAppPage>(manifest: DocsManifest<Page>, cached: ManifestPageIndex): boolean {
  const sections = manifest.sections ?? null
  const pages = manifest.pages ?? null
  if (
    cached.root !== (manifest.root ?? null)
    || cached.rootPath !== (manifest.root?.path ?? null)
    || cached.sections !== sections
    || cached.sectionCount !== (sections?.length ?? 0)
    || cached.pages !== pages
    || cached.pagesLength !== (pages?.length ?? 0)
  ) return false
  for (let i = 0; i < cached.sectionCount; i++) {
    const section = sections![i]!
    if (
      section !== cached.sectionRefs[i]
      || section.pages !== cached.sectionPages[i]
      || section.pages.length !== cached.sectionLengths[i]
    ) return false
  }
  return true
}

export function findManifestPage<Page extends DocsAppPage>(manifest: DocsManifest<Page>, normalizedPath: string): { page: Page, section: DocsSection<Page> | null } | null {
  const sections = manifest.sections ?? null
  const standalonePages = manifest.pages ?? null
  let cached = manifestPageIndexCache.get(manifest)
  if (!cached || !isManifestIndexValid(manifest, cached)) {
    const byPath = new Map<string, ManifestPageLocation>()
    if (sections) {
      for (let s = 0; s < sections.length; s++) {
        const pages = sections[s]!.pages
        for (let p = 0; p < pages.length; p++) {
          const path = pages[p]!.path
          if (!byPath.has(path)) byPath.set(path, { sectionIndex: s, pageIndex: p })
        }
      }
    }
    if (manifest.root && !byPath.has(manifest.root.path)) {
      byPath.set(manifest.root.path, { sectionIndex: -1, pageIndex: 0 })
    }
    if (standalonePages) {
      for (let p = 0; p < standalonePages.length; p++) {
        const path = standalonePages[p]!.path
        if (!byPath.has(path)) byPath.set(path, { sectionIndex: -2, pageIndex: p })
      }
    }
    cached = {
      root: manifest.root ?? null,
      rootPath: manifest.root?.path ?? null,
      sections,
      sectionCount: sections?.length ?? 0,
      sectionRefs: sections ? sections.slice() : [],
      sectionPages: sections ? sections.map(section => section.pages) : [],
      sectionLengths: sections ? sections.map(section => section.pages.length) : [],
      pages: standalonePages,
      pagesLength: standalonePages?.length ?? 0,
      byPath,
    }
    manifestPageIndexCache.set(manifest, cached)
  }
  const location = cached.byPath.get(normalizedPath)
  if (!location) return null
  if (location.sectionIndex >= 0 && sections) {
    const section = sections[location.sectionIndex]!
    return { page: section.pages[location.pageIndex]!, section }
  }
  if (location.sectionIndex === -1) {
    return manifest.root ? { page: manifest.root, section: null } : null
  }
  return standalonePages ? { page: standalonePages[location.pageIndex]!, section: null } : null
}

export function sectionPanelIndex(pages: readonly DocsAppPage[]): SectionPanelIndex {
  const cached = sectionPanelIndexCache.get(pages)
  if (cached && cached.length === pages.length) return cached
  const panelIndexById = new Map<string, number>()
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!
    if (page.panel && !panelIndexById.has(page.id)) panelIndexById.set(page.id, i)
  }
  const pageIndicesByPanelId = new Map<string | null, number[]>()
  const navIndicesByPanelId = new Map<string | null, number[]>()
  const navPositionByPanelId = new Map<string | null, Map<string, number>>()
  const hasPanels = panelIndexById.size > 0
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!
    const ownerId = hasPanels
      ? (panelIndexById.has(page.id) ? page.id : outerPanelId(panelIndexById, page.id))
      : null
    let bucket = pageIndicesByPanelId.get(ownerId)
    if (!bucket) {
      bucket = []
      pageIndicesByPanelId.set(ownerId, bucket)
    }
    bucket.push(i)
    if (page.navigation) {
      let navBucket = navIndicesByPanelId.get(ownerId)
      let navPos = navPositionByPanelId.get(ownerId)
      if (!navBucket || !navPos) {
        navBucket = []
        navPos = new Map()
        navIndicesByPanelId.set(ownerId, navBucket)
        navPositionByPanelId.set(ownerId, navPos)
      }
      if (!navPos.has(page.path)) navPos.set(page.path, navBucket.length)
      navBucket.push(i)
    }
  }
  const index: SectionPanelIndex = {
    length: pages.length,
    panelIndexById,
    pageIndicesByPanelId,
    navIndicesByPanelId,
    navPositionByPanelId,
  }
  sectionPanelIndexCache.set(pages, index)
  return index
}

export function matchesPanelPath(panelPaths: ReadonlySet<string>, path: string): boolean {
  if (panelPaths.has(path)) return true
  let slash = path.lastIndexOf("/")
  while (slash > 0) {
    if (panelPaths.has(path.slice(0, slash))) return true
    slash = path.lastIndexOf("/", slash - 1)
  }
  return false
}
