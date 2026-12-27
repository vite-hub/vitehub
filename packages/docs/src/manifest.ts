import { existsSync } from "node:fs"
import { join, matchesGlob, resolve } from "node:path"

import { contentSource, defineContent } from "@vite-hub/content"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { glob, useSource } from "@vite-hub/source"
import { parseFrontmatter } from "comark/plugins/frontmatter"
import yaml from "comark-content/plugins/yaml"

import { docsErrorDiagnostics } from "./error-diagnostics.ts"
import { docsManifestPages, normalizeDocsBase } from "./navigation.ts"
import { docsPageOf, docsPagePath } from "./page.ts"
import { docsFrontmatter, docsPageSchema, docsSectionSchema } from "./schema.ts"

import type { ContentCheckOptions, ContentRuntime, ContentSourceInput } from "@vite-hub/content"
import type { Source } from "@vite-hub/source"
import type { DocsSectionFile } from "./schema.ts"
import type { z } from "zod"
import type { DocsAppPage, DocsManifest, DocsPage, DocsSection } from "./types.ts"

/**
 * Pages from a Content Source, such as `glob()` or `github()` from `@vite-hub/source`. The build reads its `.md` files
 * and its `.navigation.yml` files.
 */
export type DocsContentSource = Source<string, unknown, object>

export interface DocsSource {
  /**
   * A folder of Markdown pages, or a Content Source such as `github({ repo, root })`. A folder is relative to the app
   * root for the Nuxt module and absolute for `createDocsManifest()`. The module watches a folder in development.
   */
  source: string | DocsContentSource;
  /** Public path at which these pages are mounted. Defaults to `/`. */
  mount?: string;
  /** File globs relative to this source to leave out, such as `partials/**`. */
  exclude?: string[];
  /** Adapt legacy or generated metadata before validation, without changing the source file. */
  frontmatter?: (
    data: Record<string, unknown>,
    page: { file: string; path: string; markdown: string },
  ) => Record<string, unknown>;
}

/** One entry of `sources`: a folder, a Content Source, or either one with a mount, excludes, or a frontmatter adapter. */
export type DocsSourceInput = string | DocsContentSource | DocsSource

/** A docs source with its folder made absolute: `dir` for a folder, `source` for a Content Source. */
export interface ResolvedDocsSource extends Omit<DocsSource, "source"> {
  dir?: string;
  source?: DocsContentSource;
}

export interface DocsManifestOptions {
  /** Absolute path of the content directory. Used when sources is omitted. */
  dir: string;
  base: string;
  /** Pages from folders and Content Sources. Replaces dir when supplied. */
  sources?: readonly DocsSourceInput[];
  /** Folder that relative folders and the paths of a `glob()` Source resolve from. Defaults to the working directory. */
  rootDir?: string;
  /** Section metadata, overriding the corresponding .navigation.yml fields. */
  sections?: Record<string, DocsSectionFile>;
}

const isContentSource = (input: DocsContentSource | DocsSource): input is DocsContentSource => "getKeys" in input

/** The `sources` entries with absolute folders, in order. Page `source` names, such as `docs-1`, follow this order. */
export function resolveDocsSources(inputs: readonly DocsSourceInput[], rootDir: string = process.cwd()): ResolvedDocsSource[] {
  return inputs.map((input) => {
    const { source, ...options } = typeof input === "string" || isContentSource(input) ? { source: input } : input
    const mount = normalizeDocsBase(options.mount ?? "/")
    if (mount.split("/").some((part) => part === "." || part === "..") || /[?#\\]/.test(mount))
      throw docsErrorDiagnostics.DOCS_SOURCE_MOUNT_INVALID({ mount });
    return typeof source === "string" ? { ...options, dir: resolve(rootDir, source) } : { ...options, source }
  })
}

function docsContentError(file: string, issues: readonly { path: readonly PropertyKey[], message: string }[]) {
  const details = issues
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("; ")
  return docsErrorDiagnostics.DOCS_CONTENT_INVALID({ details, file })
}

/** The name of the Content Source of a docs source. Content names allow no `-`, so it is not the page's `docs-<index>`. */
export const contentName = (index: number): string => `docs_${index}`

/**
 * One Content Source per docs source, with its Markdown pages and its `.navigation.yml` files as YAML documents. A
 * folder is a `glob()` Source of those files. A Content Source, such as `github()`, is read as it is, from `rootDir`.
 */
export function createDocsContent(
  sources: readonly Pick<ResolvedDocsSource, "dir" | "source">[],
  rootDir: string = process.cwd(),
  options: DocsContentOptions = {},
): ContentRuntime {
  return defineContent({
    route: false,
    live: false,
    plugins: [yaml({ onError: "throw" })],
    ...options.check ? { check: options.check } : {},
    sources: Object.fromEntries(sources.map(({ dir, source }, index) => {
      const input: ContentSourceInput = source
        ? () => useSource(source, { rootDir })
        : dir && existsSync(dir)
          ? () => useSource(glob({ include: ["**/*.md", "**/.navigation.yml"], dot: true }), { rootDir: dir })
          : { items: async () => [] }
      const url = options.url
      return [contentName(index), url ? contentSource(input, { url: ({ id }) => url(index, id) }) : input]
    })),
  })
}

/** What `createDocsContent()` adds for `content.check()`. */
export interface DocsContentOptions {
  /** The page URL of a document of the source at `index`, by its Content id, such as `guide/start`, or null for no page. */
  url?: (index: number, id: string) => string | null
  check?: ContentCheckOptions
}

interface DocsContentFile {
  file: string;
  label: string;
  data: Record<string, unknown>;
  markdown?: string;
  source: ResolvedDocsSource;
  index: number;
}

const CONTENT_READ_CONCURRENCY = 16

async function listDocsContent(content: ContentRuntime, sources: readonly ResolvedDocsSource[]): Promise<DocsContentFile[]> {
  const files: DocsContentFile[] = []
  for (const [index, source] of sources.entries()) {
    const name = contentName(index)
    const reader = content.getSource(name)!
    const listed = new Map((await content.list(name)).map(file => [file.meta.key.slice(name.length + 1), file.data]))
    const keys = (await reader.keys()).sort()
    const relevant: Array<{ file: string, navigation: boolean }> = []
    for (const file of keys) {
      const navigation = file === ".navigation.yml" || file.endsWith("/.navigation.yml")
      if (!navigation && !file.endsWith(".md")) continue
      if (source.exclude?.some((pattern) => matchesGlob(file, pattern))) continue
      relevant.push({ file, navigation })
    }
    const entries = await mapWithLimit(relevant, CONTENT_READ_CONCURRENCY, async ({ file, navigation }): Promise<DocsContentFile> => {
      const markdown = !navigation && (source.frontmatter || source.source || !listed.has(file)) ? String(await reader.getItem(file)) : undefined
      const data = listed.get(file) ?? (markdown === undefined ? {} : parseFrontmatter(markdown).data)
      const label = source.dir ? join(source.dir, file) : file
      return { file, label, data, ...(markdown === undefined ? {} : { markdown }), source, index }
    })
    files.push(...entries)
  }
  return files
}

/** The manifest, and the Markdown of each page of a Content Source, which the server cannot read from a folder. */
export interface DocsContentSnapshot {
  manifest: DocsManifest;
  /** Pages of Content Sources: `source` is the page's `docs-<index>`, `file` its path in the Source. */
  files: { source: string; file: string; markdown: string }[];
}

/** Read every docs source through Content and compute sections, pages, and their order. */
export async function createDocsManifest(options: DocsManifestOptions): Promise<DocsManifest> {
  return (await readDocsContent(options)).manifest
}

/** Like `createDocsManifest()`, and also returns the Markdown of the pages of Content Sources. */
export async function readDocsContent(options: DocsManifestOptions): Promise<DocsContentSnapshot> {
  const sources = options.sources ? resolveDocsSources(options.sources, options.rootDir) : [{ dir: options.dir }]
  const content = createDocsContent(sources, options.rootDir)
  let listed: DocsContentFile[]
  try {
    listed = await listDocsContent(content, sources)
  }
  finally {
    await content.dispose()
  }
  return {
    manifest: docsManifestOf(options, listed),
    files: listed.flatMap(entry => entry.source.source && entry.markdown !== undefined && entry.file.endsWith(".md")
      ? [{ source: `docs-${entry.index}`, file: entry.file, markdown: entry.markdown }]
      : []),
  }
}

function docsManifestOf(options: DocsManifestOptions, listed: readonly DocsContentFile[]): DocsManifest {
  const base = normalizeDocsBase(options.base)
  const files = new Map<string, DocsContentFile>();
  const folders = new Map<string, DocsContentFile[]>();
  for (const entry of listed) {
    const logical = joinPath(normalizeDocsBase(entry.source.mount ?? "/"), entry.file).slice(1);
    if (!entry.file.endsWith(".md")) {
      const folder = logical.replace(/\/?\.navigation\.yml$/, "")
      folders.set(folder, [...folders.get(folder) ?? [], entry])
      continue
    }
    const previous = files.get(logical);
    if (previous)
      throw docsContentError(entry.label, [
        { path: ["path"], message: `${logical} is also produced by ${previous.label}` },
      ]);
    files.set(logical, entry);
  }
  const read = (logical: string, id: string, path: string): DocsPage => {
    const entry = files.get(logical)!;
    const fields = entry.source.frontmatter
      ? entry.source.frontmatter(entry.data, { file: entry.file, path, markdown: entry.markdown ?? "" })
      : entry.data;
    return {
      ...docsPageOf(parse(entry.label, docsPageSchema, docsFrontmatter(fields)), {
        id,
        path,
        file: entry.file,
      }),
      ...(options.sources ? { source: `docs-${entry.index}` } : {}),
    };
  };
  const prefix = base === "/" ? "" : `${base.slice(1)}/`;
  const rootFile = `${prefix}index.md`;
  const sectionFiles = new Map<string, string[]>();
  const standaloneFiles: string[] = [];
  for (const file of files.keys()) {
    if (file === rootFile) continue;
    const slash = file.startsWith(prefix) ? file.indexOf("/", prefix.length) : -1;
    if (slash === -1) {
      standaloneFiles.push(file);
      continue;
    }
    const id = file.slice(prefix.length, slash);
    const group = sectionFiles.get(id);
    if (group) group.push(file);
    else sectionFiles.set(id, [file]);
  }
  const sections = [...sectionFiles]
    .map(([id, entries], index): DocsSection => {
      const sectionPrefix = `${prefix}${id}/`;
      const pages = entries
        .map((file) => {
          const pageId = idOf(file.slice(sectionPrefix.length));
          return read(
            file,
            pageId,
            pageId === "index" ? joinPath(base, id) : joinPath(base, id, pageId),
          );
        })
        .sort((left, right) =>
          left.id === "index"
            ? -1
            : right.id === "index"
              ? 1
              : left.order - right.order || left.id.localeCompare(right.id),
        );
      let fields: DocsSectionFile = {};
      for (const file of folders.get(sectionPrefix.slice(0, -1)) ?? [])
        fields = { ...fields, ...parse(file.label, docsSectionSchema, file.data) };
      const navigation = parse(id, docsSectionSchema, { ...fields, ...options.sections?.[id] });
      const overview = pages.find((page) => page.id === "index");
      return {
    id,
    path: joinPath(base, id),
    title: navigation.title ?? overview?.sourceTitle ?? titleCase(id),
    description: overview?.description ?? null,
    icon: navigation.icon ?? overview?.icon ?? null,
    category: navigation.category ?? null,
    group: navigation.group ?? null,
    fold: navigation.fold ?? false,
    related: navigation.related ?? [],
    order: navigation.order ?? index,
    pages,
  }
    })
    .sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));
  const pages = standaloneFiles
    .map((file) => read(file, "", docsPagePath(file)))
    .sort((left, right) => left.path.localeCompare(right.path));
  const manifest: DocsManifest = {
    base,
    root: files.has(rootFile) ? read(rootFile, "index", base) : null,
    sections,
    pages,
  };
  const paths = new Map<string, string>()
  for (const page of docsManifestPages(manifest)) {
    const existing = paths.get(page.path)
    if (existing)
      throw docsContentError(join(options.dir, page.file), [
        { path: ["path"], message: `${page.path} is also produced by ${existing}` },
      ]);
    paths.set(page.path, page.file)
  }
  return manifest
}

function parse<TOutput>(file: string, schema: z.ZodType<TOutput>, input: unknown): TOutput {
  const result = schema.safeParse(input)
  if (!result.success) throw docsContentError(file, result.error.issues)
  return result.data
}

function idOf(file: string): string {
  return (
    file
      .replaceAll("\\", "/")
      .replace(/\.md$/, "")
      .replace(/(^|\/)index$/, "") || "index"
  );
}

/** The pages of one panel, which the app loads when a reader opens it. */
export interface DocsAppPanel {
  /** URL of the panel's Overview, such as `/docs/kv/diagnostics`. */
  path: string
  /** Id of the section that holds the panel. */
  section: string
  pages: DocsAppPage[]
}

function appPage(full: DocsPage): DocsAppPage {
  return {
    id: full.id,
    path: full.path,
    title: full.title,
    sourceTitle: full.sourceTitle,
    description: full.description,
    icon: full.icon,
    layout: full.layout,
    tutorial: full.tutorial,
    codePanel: full.codePanel,
    sidebar: full.sidebar,
    toc: full.toc,
    kind: full.kind,
    group: full.group,
    navigation: full.navigation,
    panel: full.panel,
    order: full.order,
  }
}

/**
 * The manifest that every page of the app loads, and the panels it loads on demand. Only a panel's own sidebar lists
 * the pages inside it, such as the thousands of generated diagnostics pages, so they stay out of the other pages. A
 * panel's Overview stays, with the number of listed pages inside it. A section with a panel inside another panel keeps
 * all its pages, since loading one panel would not restore the order of the other's sidebar.
 */
export function docsAppManifest(manifest: DocsManifest, options: { panels: boolean }): { manifest: DocsManifest<DocsAppPage>, panels: DocsAppPanel[] } {
  const panels: DocsAppPanel[] = []
  const sections = manifest.sections.map((section) => {
    const children = new Map<string, DocsAppPage[]>()
    if (options.panels) {
      for (const page of section.pages) {
        if (page.panel) children.set(page.id, [])
      }
    }
    function parentPanelPages(id: string): DocsAppPage[] | undefined {
      for (let slash = id.lastIndexOf("/"); slash >= 0; slash = id.lastIndexOf("/")) {
        id = id.slice(0, slash)
        const pages = children.get(id)
        if (pages) return pages
      }
    }
    if (!children.size || [...children.keys()].some(id => parentPanelPages(id))) {
      return { ...section, pages: section.pages.map(appPage) }
    }
    const pages: DocsAppPage[] = []
    for (const page of section.pages) {
      (parentPanelPages(page.id) ?? pages).push(appPage(page))
    }
    for (const page of pages) {
      const entries = children.get(page.id)
      if (!entries) continue
      page.panelSize = entries.filter(entry => entry.navigation).length
      if (entries.length) panels.push({ path: page.path, section: section.id, pages: entries })
    }
    return { ...section, pages }
  })
  return {
    manifest: { ...manifest, root: manifest.root && appPage(manifest.root), sections, pages: manifest.pages.map(appPage) },
    panels,
  }
}

type InternedString = string | number | null

interface CompactPageExtra {
  p?: string
  s?: string
  l?: DocsAppPage["layout"]
  u?: DocsAppPage["tutorial"]
  c?: DocsAppPage["codePanel"]
  b?: DocsAppPage["sidebar"]
  t?: boolean
  k?: InternedString
  g?: InternedString
  n?: boolean
  a?: true
  z?: number
}

interface CompactSectionExtra {
  p?: string
  d?: string | null
  i?: InternedString
  c?: InternedString
  g?: InternedString
  f?: 1
  r?: string[]
  o?: number
}

function buildAppDict(values: readonly (string | null | undefined)[]): { dict: string[], intern: (value: string | null) => InternedString } {
  const counts = new Map<string, number>()
  for (const value of values) {
    if (typeof value === "string" && value.length > 2) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  const dict = [...counts.entries()]
    .filter(([value, count]) => count >= 2 && (count - 1) * (value.length - 2) > 4)
    .sort((left, right) => right[1] * right[0].length - left[1] * left[0].length)
    .map(([value]) => value)
  const index = new Map(dict.map((value, position) => [value, position]))
  return { dict, intern: value => value !== null && index.has(value) ? index.get(value)! : value }
}

function encodeAppPage(page: DocsAppPage, defaultPath: string, intern: (value: string | null) => InternedString): unknown[] {
  const extra: CompactPageExtra = {}
  if (page.path !== defaultPath) extra.p = page.path
  if (page.sourceTitle !== page.title) extra.s = page.sourceTitle
  if (page.layout !== "article") extra.l = page.layout
  if (page.tutorial !== undefined) extra.u = page.tutorial
  if (page.codePanel !== undefined) extra.c = page.codePanel
  if (page.sidebar !== true) extra.b = page.sidebar
  if (page.toc !== true) extra.t = page.toc
  if (page.kind !== null) extra.k = intern(page.kind)
  if (page.group !== null) extra.g = intern(page.group)
  if (page.navigation !== true) extra.n = page.navigation
  if (page.panel !== undefined) extra.a = page.panel
  if (page.panelSize !== undefined) extra.z = page.panelSize
  const order = page.order === Number.MAX_SAFE_INTEGER ? null : page.order
  const tuple: unknown[] = [page.id, page.title, page.description, intern(page.icon), order]
  if (Object.keys(extra).length > 0) tuple.push(extra)
  else while (tuple.length > 2 && tuple.at(-1) === null) tuple.pop()
  return tuple
}

const appPageDecoder = [
  "const M = Number.MAX_SAFE_INTEGER",
  "const S = (d, v) => typeof v === \"number\" ? d[v] : v ?? null",
  "const P = (d, t, p) => { const e = t[5] || {}, r = { id: t[0], path: e.p ?? p, title: t[1], sourceTitle: e.s ?? t[1], description: t[2] ?? null, icon: S(d, t[3]), layout: e.l ?? \"article\", sidebar: e.b ?? true, toc: e.t ?? true, kind: S(d, e.k), group: S(d, e.g), navigation: e.n ?? true, order: t[4] ?? M }; if (\"u\" in e) r.tutorial = e.u; if (\"c\" in e) r.codePanel = e.c; if (\"a\" in e) r.panel = e.a; if (\"z\" in e) r.panelSize = e.z; return r }",
]

/** The module that the app imports as `#docs/manifest`. */
export function docsAppManifestSource(manifest: DocsManifest<DocsAppPage>): string {
  const strings: (string | null)[] = []
  if (manifest.root) strings.push(manifest.root.icon, manifest.root.group, manifest.root.kind)
  for (const section of manifest.sections) {
    strings.push(section.icon, section.category, section.group)
    for (const page of section.pages) strings.push(page.icon, page.group, page.kind)
  }
  for (const page of manifest.pages) strings.push(page.icon, page.group, page.kind)
  const { dict, intern } = buildAppDict(strings)
  const sections = manifest.sections.map((section, index) => {
    const defaultPath = manifest.base === "/" ? `/${section.id}` : `${manifest.base}/${section.id}`
    const pages = section.pages.map(page => encodeAppPage(page, page.id === "index" ? section.path : `${section.path}/${page.id}`, intern))
    const overview = section.pages.find(page => page.id === "index")
    const extra: CompactSectionExtra = {}
    if (section.path !== defaultPath) extra.p = section.path
    if (section.description !== (overview?.description ?? null)) extra.d = section.description
    if (section.icon !== null) extra.i = intern(section.icon)
    if (section.category !== null) extra.c = intern(section.category)
    if (section.group !== null) extra.g = intern(section.group)
    if (section.fold !== false) extra.f = 1
    if (section.related.length > 0) extra.r = section.related
    if (section.order !== index) extra.o = section.order
    return Object.keys(extra).length > 0 ? [section.id, section.title, pages, extra] : [section.id, section.title, pages]
  })
  const payload = [
    dict,
    manifest.base,
    manifest.root ? encodeAppPage(manifest.root, manifest.base, intern) : null,
    sections,
    manifest.pages.map(page => encodeAppPage(page, "", intern)),
  ]
  return [
    ...appPageDecoder,
    `const [D, base, root, sections, pages] = JSON.parse(${JSON.stringify(JSON.stringify(payload))})`,
    "export default { base, root: root && P(D, root, base), sections: sections.map((s, i) => { const e = s[3] || {}, path = e.p ?? (base === \"/\" ? \"/\" + s[0] : base + \"/\" + s[0]), ps = s[2].map(p => P(D, p, p[0] === \"index\" ? path : path + \"/\" + p[0])), ov = ps.find(p => p.id === \"index\"); return { id: s[0], path, title: s[1], description: \"d\" in e ? e.d : ov?.description ?? null, icon: S(D, e.i), category: S(D, e.c), group: S(D, e.g), fold: Boolean(e.f), related: e.r ?? [], order: e.o ?? i, pages: ps } }), pages: pages.map(p => P(D, p, \"\")) }",
    "",
  ].join("\n")
}

/** The module of one panel's pages. */
export function docsAppPanelSource(panel: DocsAppPanel): string {
  const strings: (string | null)[] = []
  for (const page of panel.pages) strings.push(page.icon, page.group, page.kind)
  const { dict, intern } = buildAppDict(strings)
  const sample = panel.pages.find(page => page.id && page.path.endsWith(`/${page.id}`))
  const prefix = sample ? sample.path.slice(0, sample.path.length - sample.id.length - 1) : ""
  const pages = panel.pages.map(page => encodeAppPage(page, `${prefix}/${page.id}`, intern))
  return [
    ...appPageDecoder,
    `const [D, prefix, pages] = JSON.parse(${JSON.stringify(JSON.stringify([dict, prefix, pages]))})`,
    "export default pages.map(p => P(D, p, prefix + \"/\" + p[0]))",
    "",
  ].join("\n")
}

function joinPath(base: string, ...segments: string[]): string {
  return `${base.replace(/\/+$/, "")}/${segments.join("/")}`
}

function titleCase(input: string): string {
  return input
    .split(/[-/]/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
