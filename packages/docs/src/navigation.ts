import type { DocsAppPage, DocsLayout, DocsManifest, DocsPage, DocsSearchSection, DocsSection } from "./types.ts"

/** A link that the site options add to the shell, such as a tutorials page or a community chat. */
export interface DocsLink {
  label: string
  to: string
  icon?: string
}

/**
 * Icons of the navigation. Frontmatter and `.navigation.yml` icons pass through `aliases`, so a site can show one icon set
 * in its sidebar while pages keep the icons that their authors chose.
 */
export interface DocsIcons {
  /** Rail icon per section id: a `@vite-hub/docs/primitive-rail` icon name or an Iconify name. */
  rail: Record<string, string>
  /** Sidebar icon per section id. It replaces the section's own icon. */
  sections: Record<string, string>
  /** Sidebar icon per page path. It replaces the page's own icon. */
  pages: Record<string, string>
  /** Replacement per icon name. */
  aliases: Record<string, string>
  /**
   * Icon prefix of the sidebar, such as `i-lucide-`, or several prefixes, such as `["i-lucide-", "i-vitehub-"]`. An icon
   * outside them that `aliases` does not map shows the fallback icon, so the sidebar keeps one style. `""` or `[]` allows
   * every icon.
   */
  family: string | string[]
  /** Icon of a page without one. */
  page: string
  /** Icon of a section without one. */
  section: string
  /**
   * Stroke width of line icons that Iconify draws 2px wide, such as Lucide. The default `1.5` matches the ViteHub icon
   * set. `false` keeps each icon as its set draws it.
   */
  stroke: number | false
}

/** One catalog row: the sections of one category, in rail order. */
export interface DocsCatalogGroup<Page extends DocsAppPage = DocsPage> {
  category: string
  sections: DocsSection<Page>[]
}

/** One group of the sidebar page list. `label` is `null` for pages without a group. */
export interface DocsSidebarGroup<Page extends DocsAppPage = DocsPage> {
  label: string | null
  pages: Page[]
  /** Whether the group starts folded. Only a labeled group of a section with `fold: true` folds. */
  fold: boolean
}

/**
 * A rail entry that holds several sections, such as every component package of a library. The rail shows one item
 * for the group, and its sidebar lists every section of the group.
 */
export interface DocsGroup {
  /** Rail label, and the value of `group` in the `.navigation.yml` of a member section. */
  title: string
  /** Rail icon. Without it, the rail shows the icon of the first section of the group. */
  icon?: string
  /** Ids of member sections. A section also joins with `group: <title>` in its `.navigation.yml`. */
  sections?: string[]
}

/** One rail item: a section alone, or the sections of a group, in rail order. */
export interface DocsRailEntry<Page extends DocsAppPage = DocsPage> {
  title: string
  /** Icon of the group. `null` shows the rail icon of the first section. */
  icon: string | null
  sections: DocsSection<Page>[]
}

/** A section in a sidebar that lists several sections: its home page, then its other listed pages by group. */
export interface DocsSidebarSection<Page extends DocsAppPage = DocsPage> {
  section: DocsSection<Page>
  home: Page | null
  groups: DocsSidebarGroup<Page>[]
}

/** One block of a sidebar that lists several sections. `category` is `null` when all the sections share one category. */
export interface DocsSidebarSectionBlock<Page extends DocsAppPage = DocsPage> {
  category: string | null
  sections: DocsSidebarSection<Page>[]
}

/** Every page of the manifest, root first. */
export function docsManifestPages<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>): Page[] {
  return [...(manifest.root ? [manifest.root] : []), ...manifest.sections.flatMap(section => section.pages), ...manifest.pages]
}

/** A URL path without a trailing slash or `/index`, as the manifest stores it. */
export function normalizeDocsPath(path: string): string {
  return path.replace(/\/+(?:index\/*)?$/, "") || "/"
}

/** A browser URL for an app-relative route or asset. Router links keep their app-relative paths. */
export function docsAppPath(path: string, appBase = "/"): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path
  const base = appBase.replace(/^\/+|\/+$/g, "")
  return base ? `/${base}${path}` : path
}

/**
 * The one URL that search engines index for an app path: the site origin, the app base, and no trailing slash or
 * `/index`. The home of the app keeps its slash, as `https://example.com/portal/`: Nitro serves an app below its base
 * only. The canonical link, the sitemap, and the trailing-slash redirect all use it, so they name one URL per page.
 */
export function docsCanonicalUrl(siteUrl: string, path: string, appBase = "/"): string {
  return `${siteUrl}${docsAppPath(normalizeDocsPath(path), appBase)}`
}

/** A docs base with one leading slash and no trailing slash: `docs/` is `/docs`, and `/` stays `/`. */
export function normalizeDocsBase(base: string): string {
  const trimmed = base.replace(/\/+$/, "")
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

/** Whether a path is the docs base or a page under it. Every path is under a base of `/`. */
export function isDocsPath(path: string, base: string): boolean {
  return base === "/" || path === base || path.startsWith(`${base}/`)
}

interface ManifestPathIndex {
  root: DocsAppPage | null | undefined
  pagesRef: DocsAppPage[] | undefined
  pagesLen: number
  sectionsRef: DocsSection<DocsAppPage>[]
  sectionsLen: number
  byPath: Map<string, { page: DocsAppPage, section: DocsSection<DocsAppPage> | null }>
}

const manifestPathIndex = new WeakMap<DocsManifest<DocsAppPage>, ManifestPathIndex>()

function getManifestPathIndex(manifest: DocsManifest<DocsAppPage>): ManifestPathIndex {
  const pagesLen = manifest.pages?.length ?? 0
  const cached = manifestPathIndex.get(manifest)
  if (
    cached && cached.root === manifest.root
    && cached.pagesRef === manifest.pages && cached.pagesLen === pagesLen
    && cached.sectionsRef === manifest.sections && cached.sectionsLen === manifest.sections.length
  ) return cached
  const byPath = new Map<string, { page: DocsAppPage, section: DocsSection<DocsAppPage> | null }>()
  for (const section of manifest.sections) {
    for (const page of section.pages) if (!byPath.has(page.path)) byPath.set(page.path, { page, section })
  }
  if (manifest.root && !byPath.has(manifest.root.path)) byPath.set(manifest.root.path, { page: manifest.root, section: null })
  if (manifest.pages) {
    for (const page of manifest.pages) if (!byPath.has(page.path)) byPath.set(page.path, { page, section: null })
  }
  const index: ManifestPathIndex = { root: manifest.root, pagesRef: manifest.pages, pagesLen, sectionsRef: manifest.sections, sectionsLen: manifest.sections.length, byPath }
  manifestPathIndex.set(manifest, index)
  return index
}

/** The page at a URL. A trailing slash and `/index` resolve to the same page. */
export function findDocsPage<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, path: string): { page: Page, section: DocsSection<Page> | null } | null {
  const found = getManifestPathIndex(manifest).byPath.get(normalizeDocsPath(path))
  if (!found) return null
  // SAFETY: the WeakMap index was built directly from this manifest's own `Page` and `DocsSection<Page>` entries.
  return found as { page: Page, section: DocsSection<Page> | null }
}

/** Loaders of the panels the app manifest leaves out, by the URL of each panel's Overview. */
export type DocsPanelLoaders = Record<string, () => Promise<{ default: DocsAppPage[] }>>

/**
 * Adds the pages of every panel that holds `path` to the app manifest, so the panel's sidebar and its pages resolve.
 * Pages that the manifest already has stay as they are, so loading twice, or a full manifest, changes nothing.
 */
export async function loadDocsPanels(manifest: DocsManifest<DocsAppPage>, path: string, loaders: DocsPanelLoaders): Promise<void> {
  const normalized = normalizeDocsPath(path)
  const section = docsSectionForPath(manifest, normalized)
  if (!section) return
  for (const panel of section.pages.filter(page => page.panel && (normalized === page.path || normalized.startsWith(`${page.path}/`)))) {
    const load = loaders[panel.path]
    if (!load) continue
    const { default: pages } = await load()
    const known = new Set(section.pages.map(page => page.path))
    const added = pages.filter(page => !known.has(page.path))
    if (added.length) {
      section.pages.push(...added)
      manifestPathIndex.delete(manifest)
    }
  }
}

/** The section that owns a path, such as `kv` for `/docs/kv/configure`. */
export function docsSectionForPath<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, path: string): DocsSection<Page> | null {
  const normalized = normalizeDocsPath(path)
  return manifest.sections.find(section => normalized === section.path || normalized.startsWith(`${section.path}/`)) ?? null
}

/** The page that a section link opens: its Overview, else its first listed page. A section without `index.md` has no page at its own path. */
export function docsSectionHome(section: DocsSection<DocsAppPage>): string {
  return (section.pages.find(page => page.path === section.path) ?? section.pages.find(page => page.navigation) ?? section.pages[0])?.path ?? section.path
}

/** The `start` option as the app reads it. Nuxt turns a `null` in runtime config into "", which reads as no start. */
export type DocsStart = { section: string, links?: Pick<DocsLink, "to">[] } | ""

/**
 * The first start link that opens a docs page to read outside the docs base, such as an Introduction outside every
 * section. It leads the start section, so the links that open it begin there. A `home`, `playground` or `learn` page is
 * not a page to read first. `null` when no start link is such a page.
 */
export function docsStartPage(manifest: DocsManifest<DocsAppPage>, start?: DocsStart): string | null {
  if (!start || !start.links?.length) return null
  const pages = new Set(docsManifestPages(manifest).filter(page => page !== manifest.root && page.layout !== "home" && !isDocsWorkspaceLayout(page.layout)).map(page => page.path))
  const link = start.links.find(candidate => pages.has(normalizeDocsPath(candidate.to)))
  return link ? normalizeDocsPath(link.to) : null
}

/**
 * The page that a "Docs" link opens: the docs base page, unless it is a `home` landing page, else the first start link
 * that is a docs page, else the start section, else the first section. `null` when the site has no docs pages.
 */
export function docsHomePath(manifest: DocsManifest<DocsAppPage>, start?: DocsStart): string | null {
  if (manifest.root && manifest.root.layout !== "home") return manifest.root.path
  const first = (start ? manifest.sections.find(section => section.id === start.section) : undefined) ?? manifest.sections[0]
  return docsStartPage(manifest, start) ?? (first ? docsSectionHome(first) : null)
}

/**
 * Whether the site shows the section rail. A rail of three or fewer items, or of sections without their own icons,
 * shows the same fallback icon several times and carries no information, so the sidebar lists every section instead.
 * The sections of one group count as one item. Only items placed in the rail count.
 */
export function docsHasRail(manifest: DocsManifest<DocsAppPage>, icons: Pick<DocsIcons, "rail" | "sections">, groups: readonly DocsGroup[] = [], options: { categories: readonly string[], railExclude: readonly string[] } = { categories: [], railExclude: [] }): boolean {
  const entries = docsRailEntries(manifest, { ...options, groups }).flat()
  return entries.length > 3 && entries.some((entry) => {
    const section = entry.sections[0]!
    return Boolean(entry.icon || section.icon || icons.rail[section.id] || icons.sections[section.id])
  })
}

/** Title of the group of a section: the `groups` entry that lists it, else the `group` of its `.navigation.yml`. */
export function docsSectionGroup(section: Pick<DocsSection<DocsAppPage>, "id" | "group">, groups: readonly DocsGroup[]): string | null {
  return groups.find(group => group.sections?.includes(section.id))?.title ?? section.group ?? null
}

/**
 * The sections that share a section's sidebar under the rail, or `null` when it lists its own pages. A group lists all
 * its sections. A section whose only listed page is its home would list that one link, so it lists its category.
 */
export function docsSidebarGroup<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, section: DocsSection<Page>, groups: readonly DocsGroup[]): { title: string, sections: DocsSection<Page>[] } | null {
  const title = docsSectionGroup(section, groups)
  if (title !== null) {
    const sections = manifest.sections.filter(candidate => docsSectionGroup(candidate, groups) === title)
    return sections.length > 1 ? { title, sections } : null
  }
  const { category } = section
  const pages = section.pages.filter(page => page.navigation)
  if (!category || pages.length !== 1 || pages[0]?.path !== docsSectionHome(section)) return null
  const sections = manifest.sections.filter(candidate => candidate.category === category)
  return sections.length > 1 ? { title: category, sections } : null
}

/** Sections grouped by category, in the order of `categories`. Sections of other categories are left out. */
export function docsCatalog<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, categories: readonly string[]): DocsCatalogGroup<Page>[] {
  return categories
    .map(category => ({ category, sections: manifest.sections.filter(section => section.category === category) }))
    .filter(group => group.sections.length > 0)
}

/**
 * Rail groups: one per catalog category except `railExclude`, then the sections without a known category.
 * Excluded topics stay reachable from the catalog and the start section.
 */
export function docsRailGroups<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, categories: readonly string[], railExclude: readonly string[]): DocsSection<Page>[][] {
  const known = new Set(categories)
  return [
    ...docsCatalog(manifest, categories).filter(group => !railExclude.includes(group.category)).map(group => group.sections),
    manifest.sections.filter(section => !section.category || !known.has(section.category)),
  ].filter(sections => sections.length > 0)
}

/**
 * Rail items in rail groups: `docsRailGroups()`, with the sections of one group in one item. The item takes the place
 * of the first section of its group that the rail shows. It holds every section of the group in manifest order, also
 * one whose category `railExclude` leaves out of the rail.
 */
export function docsRailEntries<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, options: { categories: readonly string[], railExclude: readonly string[], groups: readonly DocsGroup[] }): DocsRailEntry<Page>[][] {
  const railGroups = docsRailGroups(manifest, options.categories, options.railExclude)
  const members = new Map<string, DocsSection<Page>[]>()
  for (const section of manifest.sections) {
    const title = docsSectionGroup(section, options.groups)
    if (title === null) continue
    const group = members.get(title)
    if (group) group.push(section)
    else members.set(title, [section])
  }
  const placed = new Set<string>()
  return railGroups.map(sections => sections.flatMap((section): DocsRailEntry<Page>[] => {
    const title = docsSectionGroup(section, options.groups)
    if (title === null) return [{ title: section.title, icon: null, sections: [section] }]
    if (placed.has(title)) return []
    placed.add(title)
    return [{ title, icon: options.groups.find(group => group.title === title)?.icon ?? null, sections: members.get(title)! }]
  })).filter(entries => entries.length > 0)
}

/** The rail item of a section, or `null` for a section outside every group that the rail leaves out. */
export function docsRailEntry<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, options: { categories: readonly string[], railExclude: readonly string[], groups: readonly DocsGroup[] }, section: DocsSection<Page>): DocsRailEntry<Page> | null {
  return docsRailEntries(manifest, options).flat().find(entry => entry.sections.some(candidate => candidate.id === section.id)) ?? null
}

/**
 * Blocks of a sidebar that lists several sections, such as a group or a site without a rail. Each section shows its
 * home page, then its other listed pages. When the sections span several categories, each run of one category is a
 * block with that category as its heading.
 */
export function docsSidebarSections<Page extends DocsAppPage = DocsPage>(sections: readonly DocsSection<Page>[]): DocsSidebarSectionBlock<Page>[] {
  const headed = new Set(sections.map(section => section.category)).size > 1
  const blocks: DocsSidebarSectionBlock<Page>[] = []
  for (const section of sections) {
    const homePath = docsSectionHome(section)
    const home = section.pages.find(page => page.path === homePath && page.navigation) ?? null
    const groups = docsSidebarGroups({ ...section, pages: section.pages.filter(page => page !== home) })
    const entry = { section, home, groups }
    const category = headed ? section.category : null
    const last = blocks.at(-1)
    if (last && last.category === category) last.sections.push(entry)
    else blocks.push({ category, sections: [entry] })
  }
  return blocks
}

/**
 * Sidebar rows of a section: listed pages in order, grouped by `navigation.group` in order of first appearance. Pages
 * inside a panel are left out: the section sidebar links to each panel once, with `docsSectionPanels()`.
 */
export function docsSidebarGroups<Page extends DocsAppPage = DocsPage>(section: Pick<DocsSection<Page>, "pages" | "fold">): DocsSidebarGroup<Page>[] {
  return sidebarGroups(docsPanelPages(section, null), section.fold)
}

/**
 * How many links of a panel group the sidebar renders around the current page. A panel of a thousand codes would
 * otherwise put every code in the HTML of each of its pages, which made each page about 240 KB larger.
 */
export const docsPanelWindow = 60

/**
 * The pages of a panel group that the sidebar renders before the reader asks for more: up to {@link docsPanelWindow}
 * pages around the current one, or none in a group that does not hold it, because that group starts folded.
 */
export function docsPanelGroupWindow<Page extends Pick<DocsAppPage, "path">>(pages: readonly Page[], currentPath: string, size: number = docsPanelWindow): Page[] {
  const index = pages.findIndex(page => normalizeDocsPath(page.path) === normalizeDocsPath(currentPath))
  return pageWindow(pages, index, size)
}

function pageWindow<Page>(pages: readonly Page[], index: number, size: number): Page[] {
  if (index < 0) return []
  if (pages.length <= size) return [...pages]
  const start = Math.max(0, Math.min(index - Math.floor(size / 2), pages.length - size))
  return pages.slice(start, start + size)
}

/** Sidebar rows of a panel: its listed pages without its Overview, grouped like a section. Panels hold long lists, so their groups fold. */
export function docsPanelSidebarGroups<Page extends DocsAppPage = DocsPage>(section: Pick<DocsSection<Page>, "pages">, panel: DocsAppPage): DocsSidebarGroup<Page>[] {
  return sidebarGroups(docsPanelPages(section, panel).filter(page => page.id !== panel.id), true)
}

function sidebarGroups<Page extends DocsAppPage = DocsPage>(pages: readonly Page[], fold: boolean): DocsSidebarGroup<Page>[] {
  const groups = new Map<string | null, Page[]>()
  for (const page of pages) {
    if (!page.navigation) continue
    const label = page.group?.trim() || null
    const group = groups.get(label)
    if (group) group.push(page)
    else groups.set(label, [page])
  }
  return [...groups].map(([label, groupPages]) => {
    const heading = groupPages.length > 1 ? label : null
    return { label: heading, pages: groupPages, fold: fold && heading !== null }
  })
}

/**
 * The panel that holds a page: the Overview of the nearest folder with `navigation.panel: true`, or `null` for a page
 * outside every panel. A panel's Overview is inside its own panel.
 */
export function docsPanelOf<Page extends DocsAppPage = DocsPage>(section: Pick<DocsSection<Page>, "pages">, page: Pick<DocsAppPage, "id">): Page | null {
  return panelOf(section.pages.filter(candidate => candidate.panel), page)
}

function panelOf<Page extends DocsAppPage = DocsPage>(panels: readonly Page[], page: Pick<DocsAppPage, "id">): Page | null {
  let found: Page | null = null
  for (const panel of panels) {
    if (page.id !== panel.id && !page.id.startsWith(`${panel.id}/`)) continue
    if (!found || panel.id.length > found.id.length) found = panel
  }
  return found
}

function nearestPanelId(panelIds: ReadonlySet<string>, id: string): string | null {
  if (panelIds.has(id)) return id
  for (let slash = id.lastIndexOf("/"); slash >= 0; slash = id.lastIndexOf("/", slash - 1)) {
    const prefix = id.slice(0, slash)
    if (panelIds.has(prefix)) return prefix
    if (slash === 0) break
  }
  return null
}

function hasOuterPanel(panelIds: ReadonlySet<string>, id: string): boolean {
  for (let slash = id.lastIndexOf("/"); slash >= 0; slash = id.lastIndexOf("/", slash - 1)) {
    if (panelIds.has(id.slice(0, slash))) return true
    if (slash === 0) break
  }
  return false
}

/** The pages of one panel, or with `null` the pages of the section outside every panel. */
export function docsPanelPages<Page extends DocsAppPage = DocsPage>(section: Pick<DocsSection<Page>, "pages">, panel: Pick<DocsAppPage, "id"> | null): Page[] {
  const panelIds = new Set<string>()
  for (const candidate of section.pages) {
    if (candidate.panel) panelIds.add(candidate.id)
  }
  if (!panelIds.size) return panel ? [] : [...section.pages]
  const target = panel?.id ?? null
  return section.pages.filter(page => nearestPanelId(panelIds, page.id) === target)
}

/** The same sequence for the page route and its raw Markdown copy. */
export function docsPageNavigation(found: { page: DocsPage, section: DocsSection | null } | null): { panel: DocsPage | null, pages: DocsPage[], index: number } {
  const section = found?.section
  const panel = found?.section ? docsPanelOf(found.section, found.page) : null
  const pages = section ? docsPanelPages(section, panel).filter(page => page.navigation) : []
  return { panel, pages, index: pages.findIndex(page => page.path === found?.page.path) }
}

/** The listed panels of a section, each with the number of listed pages inside it. The section sidebar links to each one. */
export function docsSectionPanels<Page extends DocsAppPage = DocsPage>(section: Pick<DocsSection<Page>, "pages">): { page: Page, count: number }[] {
  const panelPages: Page[] = []
  const panelIds = new Set<string>()
  for (const page of section.pages) {
    if (page.panel) {
      panelPages.push(page)
      panelIds.add(page.id)
    }
  }
  if (!panelIds.size) return []
  const topPanels = panelPages.filter(page => page.navigation && !hasOuterPanel(panelIds, page.id))
  if (!topPanels.length) return []
  let counts: Map<string, number> | undefined
  if (topPanels.some(page => page.panelSize === undefined)) {
    counts = new Map<string, number>()
    for (const candidate of section.pages) {
      if (!candidate.navigation) continue
      const owner = nearestPanelId(panelIds, candidate.id)
      if (owner !== null && owner !== candidate.id) counts.set(owner, (counts.get(owner) ?? 0) + 1)
    }
  }
  return topPanels.map(page => ({ page, count: page.panelSize ?? counts?.get(page.id) ?? 0 }))
}

/**
 * The page that a rail item opens. Inside a panel, the rail keeps the reader in it: a section with a panel of the same
 * folder name opens that panel. Any other section opens its home page.
 */
export function docsRailTarget(section: DocsSection<DocsAppPage>, panel: Pick<DocsAppPage, "id"> | null): string {
  const same = panel ? section.pages.find(page => page.panel && page.id === panel.id) : undefined
  return same?.path ?? docsSectionHome(section)
}

/** Whether search engines may index a page. `seo.index: false` keeps it out of the sitemap, llms.txt, and the prerender, and search lists only its title. */
export function docsPageIndexed(page: Pick<DocsPage, "seo">): boolean {
  return page.seo?.index !== false
}

/** Every page that search engines may index, root first. */
export function docsIndexedPages(manifest: DocsManifest): DocsPage[] {
  return docsManifestPages(manifest).filter(docsPageIndexed)
}

/**
 * One search record for each page that search engines skip: its title and description, without its headings. The record
 * ranks as a heading under its section, so a long tail of generated pages, such as error codes, stays below the real pages.
 */
export function docsUnindexedSearchSections(manifest: DocsManifest): DocsSearchSection[] {
  const record = (page: DocsPage, titles: string[]): DocsSearchSection => ({ id: page.path, title: page.sourceTitle, titles, level: 2, content: page.description ?? "", indexed: false })
  return [
    ...manifest.sections.flatMap(section => section.pages.filter(page => !docsPageIndexed(page)).map(page => record(page, [section.title]))),
    ...[...(manifest.root ? [manifest.root] : []), ...manifest.pages].filter(page => !docsPageIndexed(page)).map(page => record(page, [])),
  ]
}

/** Search the navigation while the full index loads. The app already has these pages. */
export function createDocsPageSearch(manifest: DocsManifest<DocsAppPage>): ReturnType<typeof createDocsSearch> {
  const pages = docsManifestPages(manifest).filter(page => page.navigation).map(page => ({
    id: page.path, title: page.sourceTitle, titles: [], level: 1, content: page.description ?? "",
  }))
  return createDocsSearch(docsPanelSearchSections(manifest, pages))
}

/**
 * Marks the records of a panel's Overview and of the pages inside the panel, such as `/docs/kv/diagnostics` and its
 * error code pages. Search lists them after the section's own pages, unless the title is the query, such as `KV_DISABLED`.
 */
export function docsPanelSearchSections(manifest: DocsManifest<DocsAppPage>, records: readonly DocsSearchSection[]): DocsSearchSection[] {
  const panelPaths = new Set<string>()
  for (const section of manifest.sections) {
    for (const page of section.pages) {
      if (page.panel) panelPaths.add(normalizeDocsPath(page.path))
    }
  }
  if (!panelPaths.size) return [...records]
  const pathCache = new Map<string, boolean>()
  const isPanelPath = (raw: string): boolean => {
    const cached = pathCache.get(raw)
    if (cached !== undefined) return cached
    const path = normalizeDocsPath(raw)
    let matched = panelPaths.has(path)
    if (!matched) {
      for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
        if (panelPaths.has(path.slice(0, slash))) {
          matched = true
          break
        }
      }
    }
    pathCache.set(raw, matched)
    return matched
  }
  return records.map((record) => {
    const hash = record.id.indexOf("#")
    const rawPath = hash === -1 ? record.id : record.id.slice(0, hash)
    return isPanelPath(rawPath) ? { ...record, panel: true } : record
  })
}

/** Sections listed under Related, in the order that `.navigation.yml` declares them. */
export function docsRelatedSections<Page extends DocsAppPage = DocsPage>(manifest: DocsManifest<Page>, section: DocsSection<Page>): DocsSection<Page>[] {
  return section.related
    .map(id => manifest.sections.find(candidate => candidate.id === id))
    .filter((candidate): candidate is DocsSection<Page> => candidate !== undefined && candidate.id !== section.id)
}

function iconOf(icons: DocsIcons, icon: string | null, fallback: string): string {
  if (!icon) return fallback
  const family = typeof icons.family === "string" ? [icons.family] : icons.family
  const allowed = family.length === 0 || family.some(prefix => icon.startsWith(prefix))
  return icons.aliases[icon] ?? (allowed ? icon : fallback)
}

/** Sidebar icon of a page. */
export function docsPageIcon(icons: DocsIcons, page: Pick<DocsAppPage, "path" | "icon">): string {
  return icons.pages[normalizeDocsPath(page.path)] ?? iconOf(icons, page.icon, icons.page)
}

/** Sidebar and catalog icon of a section. */
export function docsSectionIcon(icons: DocsIcons, section: Pick<DocsSection<DocsAppPage>, "id" | "icon">): string {
  return icons.sections[section.id] ?? iconOf(icons, section.icon, icons.section)
}

/** Rail icon of a section. Without a rail entry the rail shows the sidebar icon. */
export function docsRailIcon(icons: DocsIcons, section: Pick<DocsSection<DocsAppPage>, "id" | "icon">): string {
  return icons.rail[section.id] ?? docsSectionIcon(icons, section)
}

/**
 * Draws a 2px line icon with `stroke` instead. @nuxt/icon passes only the icon body in its CSS mode, so the icon is
 * recognized by its body: Lucide draws `stroke-width="2"` with round joins. Filled icons, such as brand logos, have no
 * stroke and stay as they are.
 */
export function docsIconStroke(body: string, stroke: number): string {
  if (!body.includes('stroke-linejoin="round"')) return body
  return body.replaceAll('stroke-width="2"', `stroke-width="${stroke}"`)
}

/** URL of the raw Markdown twin of a page path, such as `/raw/docs/kv.md`. `/` has `/raw/index.md`. */
export function docsRawPath(path: string): string {
  const normalized = normalizeDocsPath(path)
  return normalized === "/" ? "/raw/index.md" : `/raw${normalized}.md`
}

/** File of the raw Markdown twin in the build's raw folder, such as `docs/kv.md`. */
export function docsRawFile(path: string): string {
  return docsRawPath(path).slice("/raw/".length)
}

/** Identifies the generated footer even when runtime config overrides its build-time URLs. */
export const docsRawSectionLinksMarker = "\n<!-- vitehub-docs:section-links -->\n"

/**
 * The end of a page's raw Markdown copy: the pages of its section in sidebar order, the next page, and the llms.txt
 * index. An agent that reads one page finds the pages beside it without loading the index of the whole site. A sidebar
 * group other than the page's own shows as one link to its first page. Inside a panel, show its Overview and up to
 * three nearby pages so a long list of error codes stays short.
 * `siteUrl` is the public origin with the app base, such as `https://docs.example.com/portal`.
 */
export function docsRawSectionLinks(manifest: DocsManifest, path: string, siteUrl: string): string {
  const found = findDocsPage(manifest, path)
  const section = found?.section
  const { panel, pages, index } = docsPageNavigation(found)
  const url = (page: DocsPage) => `${siteUrl}${docsRawPath(page.path)}`
  const item = (page: DocsPage) => `[${page.title}](${url(page)})${page === pages[index] ? " (this page)" : ""}`
  const blocks: string[] = []
  if (section && pages.length > 1) {
    const listed = panel ? pageWindow(pages, index, 3) : pages
    if (panel?.navigation && !listed.includes(panel)) listed.unshift(panel)
    const lines = sidebarGroups(listed, section.fold).flatMap(({ label, pages: grouped }) => {
      if (label === null) return grouped.map(page => `- ${item(page)}`)
      if (!grouped.includes(pages[index]!)) return [`- [${label}](${url(grouped[0]!)})`]
      return [`- ${label}`, ...grouped.map(page => `  - ${item(page)}`)]
    })
    blocks.push("## In this section", lines.join("\n"))
    const next = index >= 0 ? pages[index + 1] : undefined
    if (next) blocks.push(`Next: [${next.title}](${url(next)})`)
  }
  blocks.push(`All pages: [llms.txt](${siteUrl}/llms.txt)`)
  return `${docsRawSectionLinksMarker}${blocks.join("\n\n")}\n`
}

/**
 * Cookie that keeps a collapsed sidebar open after the reader opens it, on every page that starts collapsed. A host
 * that serves prerendered HTML reads it.
 */
export const docsTutorialNavigationCookie = "vh-tutorial-navigation"

/**
 * Whether a layout fills the page with a workspace: `playground` and `learn`. Such a page renders in the docs shell
 * wherever it lives, and fills the viewport under the header.
 */
export function isDocsWorkspaceLayout(layout: DocsLayout | undefined): layout is "playground" | "learn" {
  return layout === "playground" || layout === "learn"
}

/**
 * The Nuxt layout of a docs page. A workspace page, and a page in a section, at the root or behind a start link, render
 * in the docs shell. A home page and any other page use `article`, the article layout of the app.
 */
export function docsLayoutFor<Article extends string>(
  page: { layout?: DocsLayout, path: string },
  options: { article: Article, root?: string, section: boolean, startLink: boolean },
): "docs" | Article {
  if (isDocsWorkspaceLayout(page.layout)) return "docs"
  return page.layout !== "home" && (options.section || page.path === options.root || options.startLink) ? "docs" : options.article
}

/** Whether a docs page starts with its sidebar collapsed: `sidebar: "collapsed"`, or a code panel tutorial that keeps it. */
export function docsSidebarCollapses(page: Pick<DocsPage, "sidebar" | "codePanel">): boolean {
  return page.sidebar === "collapsed" || (page.codePanel === true && page.sidebar !== false)
}

/** Links of the page actions: the Markdown twin and chat tools that read it. */
export interface DocsMarkdownLinks {
  /** Raw Markdown path on the current origin. Local and preview hosts serve it too. */
  markdownPath: string
  /** Canonical raw Markdown URL that external chat tools can fetch. */
  markdownUrl: string
  prompt: string
  chatGptUrl: string
  claudeUrl: string
}

/** Page action links of a docs page. `site.url` is the canonical origin. */
export function docsMarkdownLinks(site: { name: string, url: string }, path: string, appBase = "/"): DocsMarkdownLinks {
  const markdownPath = docsAppPath(docsRawPath(path), appBase)
  const markdownUrl = `${site.url}${markdownPath}`
  const prompt = `Read ${markdownUrl} from the ${site.name} documentation. Use it as context to answer my questions and to help me apply it in my project.`
  return {
    markdownPath,
    markdownUrl,
    prompt,
    chatGptUrl: `https://chatgpt.com/?hints=search&q=${encodeURIComponent(prompt)}`,
    claudeUrl: `https://claude.ai/new?q=${encodeURIComponent(prompt)}`,
  }
}

/** Install deeplinks of an HTTP MCP server. The formats match the @nuxtjs/mcp-toolkit deeplink route. */
export function docsMcpInstallLinks(server: { name: string, url: string }): { cursor: string, vscode: string } {
  const config = btoa(JSON.stringify({ type: "http", url: server.url }))
  return {
    cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(server.name)}&config=${encodeURIComponent(config)}`,
    vscode: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: server.name, type: "http", url: server.url }))}`,
  }
}

function searchWords(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+/gu) ?? []
}

const identifierBoundary = /[\p{Ll}\p{N}](?=\p{Lu})|\p{Lu}(?=\p{Lu}\p{Ll})/gu

function indexWords(text: string): string[] {
  const words = new Set<string>()
  for (const word of searchWords(text)) {
    const lower = word.toLowerCase()
    words.add(lower)
    if (word === lower) continue
    const spaced = word.replace(identifierBoundary, "$& ")
    if (spaced !== word) {
      for (const part of spaced.split(" ")) words.add(part.toLowerCase())
    }
  }
  return [...words]
}

function allowedTypos(word: string): number {
  return word.length < 4 ? 0 : word.length < 8 ? 1 : 2
}

let editBefore = new Uint8Array(64)
let editPrevious = new Uint8Array(64)
let editCurrent = new Uint8Array(64)

function editDistance(left: string, right: string, max: number): number {
  const leftLen = left.length
  const rightLen = right.length
  if (Math.abs(leftLen - rightLen) > max) return max + 1
  const needed = rightLen + 2
  if (needed > editPrevious.length) {
    let size = editPrevious.length
    while (size < needed) size *= 2
    editBefore = new Uint8Array(size)
    editPrevious = new Uint8Array(size)
    editCurrent = new Uint8Array(size)
  }
  const ceiling = max + 1
  let before = editBefore
  let previous = editPrevious
  let current = editCurrent
  const initTo = Math.min(rightLen, ceiling)
  for (let j = 0; j <= initTo; j++) previous[j] = j
  for (let i = 1; i <= leftLen; i++) {
    const from = Math.max(1, i - max)
    const to = Math.min(rightLen, i + max)
    current[from - 1] = from === 1 ? i : ceiling
    let best = from === 1 ? i : ceiling
    const leftCode = left.charCodeAt(i - 1)
    const leftPrevCode = i > 1 ? left.charCodeAt(i - 2) : -1
    for (let j = from; j <= to; j++) {
      const rightCode = right.charCodeAt(j - 1)
      let value = previous[j]! + 1
      const insertion = current[j - 1]! + 1
      if (insertion < value) value = insertion
      const substitution = previous[j - 1]! + (leftCode === rightCode ? 0 : 1)
      if (substitution < value) value = substitution
      if (i > 1 && j > 1 && leftCode === right.charCodeAt(j - 2) && leftPrevCode === rightCode) {
        const transposition = before[j - 2]! + 1
        if (transposition < value) value = transposition
      }
      if (value > ceiling) value = ceiling
      current[j] = value
      if (value < best) best = value
    }
    if (best > max) return ceiling
    if (to < rightLen) current[to + 1] = ceiling
    const recycled = before
    before = previous
    previous = current
    current = recycled
  }
  return previous[rightLen]!
}

function lowerBound(sorted: readonly string[], target: string): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (sorted[mid]! < target) low = mid + 1
    else high = mid
  }
  return low
}

interface SearchEntry {
  record: DocsSearchSection
  order: number
  originalTitle: string
  titleLength: number
  titleWeight: number
  unindexed: number
}

interface PostingLists {
  title?: number[]
  keywords?: number[]
  trail?: number[]
  content?: number[]
}

const pageTitleWeight = 100
const headingWeight = 40
const keywordWeight = 30
const trailWeight = 15
const contentWeight = 5
const tierScore = [0, 0.4, 0.6, 0.8, 1] as const

/**
 * The search of the docs dialog. Every query word must match the record. Records whose titles or keywords match more
 * query words come first, then the higher score: page titles over headings and keywords over text. Titles tolerate typos and prefixes, text
 * matches whole words and prefixes. Ties keep the order of the index, which follows the navigation.
 */
export function createDocsSearch(records: readonly DocsSearchSection[]): (query: string, limit: number) => DocsSearchSection[] {
  const postings = new Map<string, PostingLists>()
  const addField = (words: readonly string[], field: keyof PostingLists, order: number) => {
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!
      let lists = postings.get(word)
      if (!lists) {
        lists = {}
        postings.set(word, lists)
      }
      const bucket = lists[field]
      if (bucket) bucket.push(order)
      else lists[field] = [order]
    }
  }
  const entries: SearchEntry[] = records.map((record, order) => {
    const title = indexWords(record.title)
    const keywords = indexWords((record.keywords ?? []).join(" "))
    const trail = indexWords(record.titles.join(" "))
    const content = indexWords(record.content)
    addField(title, "title", order)
    addField(keywords, "keywords", order)
    addField(trail, "trail", order)
    addField(content, "content", order)
    return {
      record,
      order,
      originalTitle: searchWords(record.title.toLowerCase()).join(" "),
      titleLength: title.length,
      titleWeight: record.level === 1 ? pageTitleWeight : headingWeight,
      unindexed: Number(record.indexed === false),
    }
  })
  const vocab = [...postings.keys()].sort()
  const wordToId = new Map<string, number>()
  const vocabPostings: PostingLists[] = Array.from({ length: vocab.length })
  const fuzzyByLen = new Map<number, number[]>()
  const trigrams = new Map<string, number[]>()
  for (let id = 0; id < vocab.length; id++) {
    const word = vocab[id]!
    wordToId.set(word, id)
    const lists = postings.get(word)!
    vocabPostings[id] = lists
    if (lists.title || lists.keywords || lists.trail) {
      const bucket = fuzzyByLen.get(word.length)
      if (bucket) bucket.push(id)
      else fuzzyByLen.set(word.length, [id])
    }
    for (let start = 0; start <= word.length - 3; start++) {
      const gram = word.slice(start, start + 3)
      const bucket = trigrams.get(gram)
      if (!bucket) trigrams.set(gram, [id])
      else if (bucket[bucket.length - 1] !== id) bucket.push(id)
    }
  }
  const count = entries.length
  const wordTitle = new Uint8Array(count)
  const wordKeywords = new Uint8Array(count)
  const wordTrail = new Uint8Array(count)
  const wordContent = new Uint8Array(count)
  const wordMark = new Uint32Array(count)
  const entryGen = new Uint32Array(count)
  const totalInTitles = new Uint16Array(count)
  const totalScore = new Float64Array(count)
  let gen = 0
  return (query, limit) => {
    const words = [...new Set(searchWords(query.toLowerCase()))]
    if (!words.length || !count) return []
    if (gen + words.length + 2 >= 0x7fff_0000) {
      gen = 0
      entryGen.fill(0)
      wordMark.fill(0)
    }
    const baseGen = gen
    gen += words.length + 1
    let active: number[] = []
    for (let wi = 0; wi < words.length; wi++) {
      const q = words[wi]!
      const prevGen = baseGen + wi
      const stepGen = prevGen + 1
      const requirePrev = wi > 0
      const nextActive: number[] = []
      const touch = (list: number[] | undefined, target: Uint8Array, tier: number) => {
        if (!list) return
        for (let i = 0; i < list.length; i++) {
          const entryIndex = list[i]!
          if (requirePrev && entryGen[entryIndex] !== prevGen) continue
          if (wordMark[entryIndex] !== stepGen) {
            wordMark[entryIndex] = stepGen
            wordTitle[entryIndex] = wordKeywords[entryIndex] = wordTrail[entryIndex] = wordContent[entryIndex] = 0
            nextActive.push(entryIndex)
          }
          if (tier > target[entryIndex]!) target[entryIndex] = tier
        }
      }
      const applyWord = (wordId: number, tier: number, includeContent: boolean) => {
        const lists = vocabPostings[wordId]!
        touch(lists.title, wordTitle, tier)
        touch(lists.keywords, wordKeywords, tier)
        touch(lists.trail, wordTrail, tier)
        if (includeContent) touch(lists.content, wordContent, tier)
      }
      const exactId = wordToId.get(q)
      if (exactId !== undefined) applyWord(exactId, 4, true)
      for (let id = lowerBound(vocab, q); id < vocab.length && vocab[id]!.startsWith(q); id++) {
        if (id !== exactId) applyWord(id, 3, true)
      }
      if (q.length >= 3) {
        let candidates = trigrams.get(q.slice(0, 3))
        if (candidates && q.length > 3) {
          const tail = trigrams.get(q.slice(q.length - 3))
          if (!tail) candidates = undefined
          else if (tail.length < candidates.length) candidates = tail
        }
        if (candidates && q.length >= 6) {
          const midStart = (q.length - 3) >> 1
          const middle = trigrams.get(q.slice(midStart, midStart + 3))
          if (!middle) candidates = undefined
          else if (middle.length < candidates.length) candidates = middle
        }
        if (candidates) {
          for (let i = 0; i < candidates.length; i++) {
            const id = candidates[i]!
            const candidate = vocab[id]!
            if (!candidate.startsWith(q) && candidate.includes(q)) applyWord(id, 1, true)
          }
        }
      }
      const typos = allowedTypos(q)
      if (typos) {
        const minLen = Math.max(1, q.length - typos)
        const maxLen = q.length + typos
        for (let len = minLen; len <= maxLen; len++) {
          const bucket = fuzzyByLen.get(len)
          if (!bucket) continue
          for (let i = 0; i < bucket.length; i++) {
            const id = bucket[i]!
            const candidate = vocab[id]!
            if (candidate.startsWith(q) || (q.length >= 3 && candidate.includes(q))) continue
            if (editDistance(q, candidate, typos) <= typos) applyWord(id, 2, false)
          }
        }
      }
      if (!nextActive.length) return []
      for (let i = 0; i < nextActive.length; i++) {
        const entryIndex = nextActive[i]!
        const title = tierScore[wordTitle[entryIndex]!]! * entries[entryIndex]!.titleWeight
        const keyword = tierScore[wordKeywords[entryIndex]!]! * keywordWeight
        const trail = tierScore[wordTrail[entryIndex]!]! * trailWeight
        const content = tierScore[wordContent[entryIndex]!]! * contentWeight
        const best = Math.max(title, keyword, trail, content)
        if (wi === 0) {
          totalInTitles[entryIndex] = title || keyword || trail ? 1 : 0
          totalScore[entryIndex] = best
        }
        else {
          if (title || keyword || trail) totalInTitles[entryIndex] = totalInTitles[entryIndex]! + 1
          totalScore[entryIndex] = totalScore[entryIndex]! + best
        }
        entryGen[entryIndex] = stepGen
      }
      active = nextActive
    }
    const phrase = words.join(" ")
    const hits = active.map((entryIndex) => {
      const entry = entries[entryIndex]!
      const exact = entry.originalTitle === phrase
      const score = exact ? totalScore[entryIndex]! + entry.titleWeight / 2 : totalScore[entryIndex]!
      return { entry, inTitles: totalInTitles[entryIndex]!, score, nested: entry.record.panel === true && !exact }
    })
    hits.sort((left, right) =>
      right.inTitles - left.inTitles
      || left.entry.unindexed - right.entry.unindexed
      || Number(left.nested) - Number(right.nested)
      || right.score - left.score
      || left.entry.titleLength - right.entry.titleLength
      || left.entry.order - right.entry.order)
    return hits.slice(0, limit).map(hit => hit.entry.record)
  }
}
