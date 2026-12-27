import { detachString } from "@vite-hub/internal/strings"
import { ELEMENT_NODE, parse, walkSync } from "ultrahtml"

import { docsErrorDiagnostics } from "./error-diagnostics.ts"
import type { Diagnostic } from "nostics"
import type { DocsLinkDocument } from "./check-links.ts"

/**
 * The search checks that every prerendered page must pass. The limits are those of common site audits, such as OpenSEO
 * and Ahrefs: a title of 10 to 60 characters, a description of 70 to 160, one `h1`, headings that go down one level at
 * a time, at least 150 words of text, and at most 2 MB (2,000,000 bytes) of HTML, because Googlebot reads only the first
 * 2 MB of a page.
 */
export const docsSeoLimits = {
  title: { min: 10, max: 60 },
  description: { min: 70, max: 160 },
  words: 150,
  bytes: 2_000_000,
}

/**
 * The Open Graph tags that a share preview needs. Without one, site audits call the tags incomplete. A page without a
 * share image says so with `twitter:card` set to `summary`, and a site without `site.url` has no URL to give.
 */
export const docsOpenGraphTags = ["og:title", "og:type", "og:image", "og:url"] as const

/** What the check reads from the HTML of one prerendered page. */
export interface DocsSeoPage {
  /** The app path, such as `/docs/kv`. */
  path: string
  title: string
  description: string
  /** The path of the canonical link, or `null` without one. A page whose canonical is another page is a copy. */
  canonical: string | null
  noindex: boolean
  /** A `<meta http-equiv="refresh">` page, which Nitro writes for a redirect. */
  redirect: boolean
  /** The size of the HTML in bytes. */
  bytes: number
  /** The tags of {@link docsOpenGraphTags} that the head does not set. */
  openGraphMissing: string[]
  /** The `twitter:card` value, such as `summary` for a page without a share image. */
  twitterCard: string | null
  h1: number
  /** The first heading that skips a level, such as `h1 → h3`. */
  headingSkip: string | null
  words: number
  /** App paths of the links on the page, without query and fragment. */
  links: string[]
}

const hiddenElements = /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi
const hiddenTagNames = /^(?:script|style|noscript|svg|template|head)$/i
const linkSrcTags = /^(?:audio|embed|iframe|img|input|script|source|track|video)$/
const blockTags = /<\/?(?:address|article|aside|blockquote|br|caption|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|main|nav|ol|p|pre|section|summary|table|td|th|tr|ul)\b[^>]*>/gi

function buildSeoPage(path: string, html: string, origin: string, levels: number[]): DocsSeoPage {
  const site = parseSiteOrigin(origin)
  const pageBase = new URL(`${site.origin}${site.base}${path}`)
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ""
  const body = (html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html).replace(hiddenElements, " ")
  const meta = (name: string) => attribute(head.match(new RegExp(`<meta\\b[^>]*\\b(?:name|http-equiv)=["']${name}["'][^>]*>`, "i"))?.[0], "content")
  const canonical = attribute(head.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0], "href")
  const openGraph = new Set<string>()
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const property = attribute(tag, "property")
    if (property && attribute(tag, "content")?.trim()) openGraph.add(property.toLowerCase())
  }
  const skip = levels.findIndex((level, index) => index > 0 && level > levels[index - 1]! + 1)
  const text = decode(body.replace(blockTags, " ").replace(/<[^>]+>/g, ""))
  const links = new Set<string>()
  for (const match of body.matchAll(/<a\b[^>]*>/gi)) {
    const link = appPath(attribute(match[0], "href"), pageBase, site)
    if (link) links.add(detachString(link))
  }
  const canonicalPath = canonical === undefined ? null : appPath(canonical, pageBase, site) ?? canonical
  const twitterCard = meta("twitter:card")?.trim() || null
  return {
    path,
    title: detachString(decode(head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim()),
    description: detachString((meta("description") ?? "").trim()),
    canonical: canonicalPath === null ? null : detachString(canonicalPath),
    noindex: /\bnoindex\b/i.test(meta("robots") ?? ""),
    redirect: meta("refresh") !== undefined,
    bytes: Buffer.byteLength(html),
    openGraphMissing: docsOpenGraphTags.filter(tag => !openGraph.has(tag)),
    twitterCard: twitterCard === null ? null : detachString(twitterCard),
    h1: levels.filter(level => level === 1).length,
    headingSkip: skip > 0 ? `h${levels[skip - 1]} → h${levels[skip]}` : null,
    words: text.split(/\s+/).filter(Boolean).length,
    links: [...links],
  }
}

/**
 * Reads one prerendered HTML page at an app path. `origin` is the site URL with the app base, such as
 * `https://acme.dev/help`, so links and the canonical link turn into app paths too.
 */
export function readDocsSeoPage(path: string, html: string, origin: string): DocsSeoPage {
  const body = (html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html).replace(hiddenElements, " ")
  const levels: number[] = []
  walkSync(parse(body), (node, parent) => {
    if (node.type !== ELEMENT_NODE || !/^h[1-6]$/i.test(node.name)) return
    for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.type === ELEMENT_NODE && ancestor.attributes.class?.split(/\s+/).includes("docs-example-preview")) return
    }
    levels.push(Number(node.name[1]))
  })
  return buildSeoPage(path, html, origin, levels)
}

/**
 * Parses one prerendered HTML page once to produce both its SEO audit record and its link-check document.
 */
export function readDocsSeoAndLinks(path: string, html: string, origin: string): { seo: DocsSeoPage, links: DocsLinkDocument } {
  const hasBody = /<body\b/i.test(html)
  const levels: number[] = []
  const ids = new Set<string>()
  const links: string[] = []
  let base: string | undefined
  walkSync(parse(html), (node, parent) => {
    if (node.type !== ELEMENT_NODE) return
    if (node.attributes.id) ids.add(detachString(decodeLink(node.attributes.id)))
    if (node.attributes.name) ids.add(detachString(decodeLink(node.attributes.name)))
    if (node.name === "base" && node.attributes.href && !base) base = decodeLink(node.attributes.href)
    if (node.name !== "base" && node.attributes.href) links.push(decodeLink(node.attributes.href))
    if (linkSrcTags.test(node.name) && node.attributes.src) links.push(decodeLink(node.attributes.src))
    if (!/^h[1-6]$/i.test(node.name)) return
    let inBody = !hasBody
    for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.type !== ELEMENT_NODE) continue
      if (hiddenTagNames.test(ancestor.name)) return
      if (ancestor.attributes.class?.split(/\s+/).includes("docs-example-preview")) return
      if (/^body$/i.test(ancestor.name)) inBody = true
    }
    if (inBody) levels.push(Number(node.name[1]))
  })
  return { seo: buildSeoPage(path, html, origin, levels), links: { ids, links, base } }
}

/** The app paths of a sitemap. `origin` is the site URL with the app base, as for {@link readDocsSeoPage}. */
export function docsSitemapPaths(xml: string, origin: string): string[] {
  const site = parseSiteOrigin(origin)
  const rootBase = new URL(`${site.origin}${site.base}/`)
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(match => appPath(decode(match[1]!), rootBase, site) ?? match[1]!)
}

/** What else {@link docsSeoProblems} must know about the site. */
export interface DocsSeoOptions {
  /**
   * App paths that are server endpoints, not pages, such as `/mcp`. A browser or a crawler that follows a link to one
   * gets an error status, so pages must show these URLs as code instead of linking to them.
   */
  endpoints?: readonly string[]
  /** App paths of `layout: playground` pages. Their content is the editor, so they have no text to count. */
  playgrounds?: readonly string[]
  /** Whether the site has `site.url`. Without it, pages have no canonical URL and no `og:url` to check. */
  siteUrl?: boolean
  withSourceLocation?: (page: DocsSeoPage, field: "title" | "description", message: string) => string
}

/** The codes of the search checks. Each code is one kind of problem, with its own fix. */
export type DocsSeoCode =
  | "DOCS_SEO_DESCRIPTION_INVALID"
  | "DOCS_SEO_HEADINGS_INVALID"
  | "DOCS_SEO_HTML_TOO_LARGE"
  | "DOCS_SEO_LINK_NOT_PAGE"
  | "DOCS_SEO_OPEN_GRAPH_INCOMPLETE"
  | "DOCS_SEO_PAGE_THIN"
  | "DOCS_SEO_PAGE_UNLINKED"
  | "DOCS_SEO_SITEMAP_NOT_PAGE"
  | "DOCS_SEO_TITLE_INVALID"

/** One problem of {@link docsSeoProblems}: its code, and one sentence that names the page and the fix. */
export interface DocsSeoProblem {
  code: DocsSeoCode
  message: string
}

/**
 * The problems of a site: each page in the sitemap must be a prerendered page and not a redirect, and each page that
 * search engines index needs its own title and description within the limits, one `h1`, headings in order, enough
 * text, complete Open Graph tags, and a link from another page. A page that is a copy, through `noindex` or a canonical
 * link to another page, is left out of those checks, and a playground page is left out of the text check. Every page
 * must stay below the size limit and must not link to a redirect or to an endpoint.
 */
export function docsSeoProblems(pages: readonly DocsSeoPage[], sitemap: readonly string[], options: DocsSeoOptions = {}): DocsSeoProblem[] {
  const problems: DocsSeoProblem[] = []
  const add = (code: DocsSeoCode, message: string) => problems.push({ code, message })
  const byPath = new Map(pages.map(page => [page.path, page]))
  const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`
  for (const page of pages) {
    if (page.bytes > docsSeoLimits.bytes) add("DOCS_SEO_HTML_TOO_LARGE", `${page.path} has ${megabytes(page.bytes)} of HTML, and Googlebot reads only the first ${megabytes(docsSeoLimits.bytes)}. Split the page, or show long lists with a component that renders less markup than a Markdown table.`)
  }
  const redirects = new Set(pages.filter(page => page.redirect).map(page => page.path))
  const endpoints = new Set(options.endpoints)
  const linkedFrom = new Map<string, string[]>()
  for (const page of pages) {
    if (page.redirect) continue
    for (const link of page.links) {
      if (redirects.has(link) || endpoints.has(link)) linkedFrom.set(link, [...linkedFrom.get(link) ?? [], page.path])
    }
  }
  for (const [link, from] of linkedFrom) {
    const where = from.length > 3 ? `${from.slice(0, 3).join(", ")} and ${from.length - 3} more pages` : from.join(", ")
    add("DOCS_SEO_LINK_NOT_PAGE", redirects.has(link)
      ? `${where} link to ${link}, which redirects. Link to the page that it redirects to.`
      : `${where} link to ${link}, an endpoint that answers a browser with an error. Write the URL as code, or link to the page that explains it.`)
  }
  for (const path of sitemap) {
    const page = byPath.get(path)
    if (!page) add("DOCS_SEO_SITEMAP_NOT_PAGE", `${path} is in the sitemap, but the build did not prerender it as a page. Remove it from the sitemap, or make it a page.`)
    else if (page.redirect) add("DOCS_SEO_SITEMAP_NOT_PAGE", `${path} is in the sitemap, but it redirects. List the page that it redirects to instead.`)
  }

  const indexed = pages.filter(page => !page.redirect && !page.noindex && (page.canonical === null || page.canonical === page.path))
  const { title, description, words } = docsSeoLimits
  const withSourceLocation = options.withSourceLocation ?? ((_page, _field, message) => message)
  const playgrounds = new Set(options.playgrounds)
  for (const page of indexed) {
    const at = page.path
    if (!page.title) add("DOCS_SEO_TITLE_INVALID", `${at} has no title. Set \`title\` in its frontmatter.`)
    else if (page.title.length < title.min || page.title.length > title.max) add("DOCS_SEO_TITLE_INVALID", withSourceLocation(page, "title", `${at} has a title of ${page.title.length} characters, "${page.title}". Keep it between ${title.min} and ${title.max}, with \`seo.title\` when the heading must stay.`))
    if (!page.description) add("DOCS_SEO_DESCRIPTION_INVALID", `${at} has no description. Set \`description\` in its frontmatter.`)
    else if (page.description.length < description.min || page.description.length > description.max) add("DOCS_SEO_DESCRIPTION_INVALID", withSourceLocation(page, "description", `${at} has a description of ${page.description.length} characters. Keep it between ${description.min} and ${description.max}.`))
    if (page.h1 !== 1) add("DOCS_SEO_HEADINGS_INVALID", `${at} has ${page.h1} h1 headings. Give it one.`)
    if (page.headingSkip) add("DOCS_SEO_HEADINGS_INVALID", `${at} skips a heading level, ${page.headingSkip}. Go down one level at a time.`)
    if (page.words < words && !playgrounds.has(page.path)) add("DOCS_SEO_PAGE_THIN", `${at} has ${page.words} words. Write at least ${words}, or merge it into another page.`)
    const missing = page.openGraphMissing.filter(tag => !(tag === "og:image" && page.twitterCard === "summary") && !(tag === "og:url" && options.siteUrl === false))
    if (missing.length) add("DOCS_SEO_OPEN_GRAPH_INCOMPLETE", `${at} has no ${missing.join(", ")} tag, so share previews and site audits call its Open Graph tags incomplete. Pages from \`useDocsSeo()\` set them; an app page that writes its own head needs them too.`)
  }
  for (const [field, code] of [["title", "DOCS_SEO_TITLE_INVALID"], ["description", "DOCS_SEO_DESCRIPTION_INVALID"]] as const) {
    const groups = new Map<string, string[]>()
    for (const page of indexed) if (page[field]) groups.set(page[field], [...groups.get(page[field]) ?? [], page.path])
    for (const [value, paths] of groups) {
      if (paths.length > 1) add(code, `${paths.join(", ")} share the ${field} "${value}". Give each page its own.`)
    }
  }

  const linked = new Set<string>()
  for (const page of pages) for (const link of page.links) if (link !== page.path) linked.add(link)
  for (const page of indexed) {
    if (page.path !== "/" && !linked.has(page.path)) add("DOCS_SEO_PAGE_UNLINKED", `No page links to ${page.path}. Link it from the navigation, the footer, or a related page.`)
  }
  return problems
}

/** `DOCS_SEO_FAILED`, which stops the build, with the list of problems in `problems`. */
export function docsSeoError(problems: readonly DocsSeoProblem[]): Diagnostic & { problems: readonly string[] } {
  const messages = problems.map(problem => problem.message)
  return Object.assign(docsErrorDiagnostics.DOCS_SEO_FAILED({ problems: messages }), { problems: messages })
}

/** One hint for each code of the problems, with the problems of that code, for `seoAudit: "warn"`. */
export function docsSeoHints(problems: readonly DocsSeoProblem[]): Diagnostic[] {
  const byCode = new Map<DocsSeoCode, string[]>()
  for (const problem of problems) byCode.set(problem.code, [...byCode.get(problem.code) ?? [], problem.message])
  return [...byCode].map(([code, messages]) => docsErrorDiagnostics[code]({ problems: messages }))
}

function attribute(tag: string | undefined, name: string): string | undefined {
  if (!tag) return undefined
  const value = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))
  return value ? decode(value[1] ?? value[2] ?? value[3] ?? "") : undefined
}

interface SiteOrigin {
  origin: string
  base: string
}

function parseSiteOrigin(origin: string): SiteOrigin {
  const site = new URL(origin || "http://docs.invalid")
  return { origin: site.origin, base: site.pathname.replace(/\/+$/, "") }
}

function appPath(href: string | undefined, pageBase: URL, site: SiteOrigin): string | null {
  if (!href || /^(?:[a-z][a-z\d+.-]*:(?!\/\/)|#)/i.test(href)) return null
  let url: URL
  try {
    url = new URL(href, pageBase)
  }
  catch {
    return null
  }
  if (url.origin !== site.origin || (site.base && url.pathname !== site.base && !url.pathname.startsWith(`${site.base}/`))) return null
  const path = url.pathname.slice(site.base.length) || "/"
  return path.length > 1 ? path.replace(/\/+$/, "") : path
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " }
const linkEntities = new Map<string, string>([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", "\""], ["apos", "'"], ["nbsp", "\u00a0"]])

function decode(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match
    const code = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return Number.isNaN(code) ? match : String.fromCodePoint(code)
  })
}

function decodeLink(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, code: string) => {
    if (!code.startsWith("#")) return linkEntities.get(code.toLowerCase()) ?? entity
    const valueCode = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))
    return valueCode > 0 && valueCode <= 0x10ffff ? String.fromCodePoint(valueCode) : "\ufffd"
  })
}
