import { detachString } from "@vite-hub/internal/strings"
import { COMMENT_NODE, DOCTYPE_NODE, ELEMENT_NODE, TEXT_NODE, parse, type Node } from "ultrahtml"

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

const charAmp = 38
const charDot = 46
const charSlash = 47
const charZero = 48
const charQuestion = 63
const charHash = 35
const charLowerH = 104

function pushGrouped<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  list.push(value)
}

function isSimplePathChar(code: number, prevSlash: boolean): boolean {
  if (code <= 32 || code >= 127) return false
  if (code === charDot && prevSlash) return false
  return code !== 34 && code !== 37 && code !== 60 && code !== 62 && code !== 92 && code !== 94 && code !== 96 && code !== 123 && code !== 125
}

const hiddenTagNames = new Set(["script", "style", "noscript", "svg", "template"])
const linkSrcTags = new Set(["audio", "embed", "iframe", "img", "input", "script", "source", "track", "video"])
const blockTagNames = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "dd", "details", "dialog", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup",
  "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "td", "th", "tr", "ul",
])

function isWhitespaceCode(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13)
  if (code < 0xa0) return false
  return code === 0xa0
    || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028
    || code === 0x2029
    || code === 0x202f
    || code === 0x205f
    || code === 0x3000
    || code === 0xfeff
}

function hasClassToken(value: string | undefined, token: string): boolean {
  if (!value) return false
  let index = value.indexOf(token)
  while (index !== -1) {
    const before = index === 0 || isWhitespaceCode(value.charCodeAt(index - 1))
    const afterIndex = index + token.length
    const after = afterIndex === value.length || isWhitespaceCode(value.charCodeAt(afterIndex))
    if (before && after) return true
    index = value.indexOf(token, index + 1)
  }
  return false
}

function getAttr(attrs: Record<string, string>, name: string): string | undefined {
  const direct = attrs[name]
  if (direct !== undefined) return direct
  const len = name.length
  for (const key in attrs) {
    if (key.length === len && key.toLowerCase() === name) return attrs[key]
  }
  return undefined
}

function hasBodyElement(node: Node): boolean {
  if (node.type === ELEMENT_NODE) {
    const name = node.name.toLowerCase()
    if (name === "body") return true
    if (name === "head" || hiddenTagNames.has(name)) return false
  }
  if ("children" in node && Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i += 1) {
      if (hasBodyElement(node.children[i]!)) return true
    }
  }
  return false
}

function childEndOffset(node: Node): number | undefined {
  if (node.type === ELEMENT_NODE) return node.loc?.[1]?.end
  if (node.type === COMMENT_NODE || node.type === DOCTYPE_NODE) return node.loc?.[1]?.end
  return undefined
}

function parseDocsSeo(path: string, html: string, origin: string, collectLinks: boolean): { seo: DocsSeoPage, links: DocsLinkDocument } {
  const site = parseSiteOrigin(origin)
  const pageBase = new URL(`${site.origin}${site.base}${path}`)
  const doc = parse(html)
  const hasBody = hasBodyElement(doc)

  const openGraph = new Set<string>()
  const seoLinks = new Set<string>()
  const ids = new Set<string>()
  const docLinks: string[] = []
  let base: string | undefined

  let seenHead = false
  let seenTitle = false
  let titleRaw = ""
  let seenDescription = false
  let descriptionRaw = ""
  let seenRobots = false
  let robotsRaw = ""
  let seenRefresh = false
  let redirect = false
  let seenTwitterCard = false
  let twitterCardRaw: string | undefined
  let seenCanonical = false
  let canonicalRaw: string | undefined

  let h1 = 0
  let prevHeadingLevel = 0
  let headingSkip: string | null = null
  let words = 0
  let inWord = false

  const countWordsInText = (text: string) => {
    const value = text.includes("&") ? decode(text) : text
    for (let i = 0; i < value.length; i += 1) {
      if (isWhitespaceCode(value.charCodeAt(i))) inWord = false
      else if (!inWord) {
        words += 1
        inWord = true
      }
    }
  }

  const countWordsInRange = (start: number, end: number) => {
    let hasAmp = false
    for (let i = start; i < end; i += 1) {
      if (html.charCodeAt(i) === charAmp) {
        hasAmp = true
        break
      }
    }
    if (hasAmp) {
      countWordsInText(html.slice(start, end))
      return
    }
    for (let i = start; i < end; i += 1) {
      if (isWhitespaceCode(html.charCodeAt(i))) inWord = false
      else if (!inWord) {
        words += 1
        inWord = true
      }
    }
  }

  const countTextBeforeNonElementNode = (parent: Node, children: Node[], index: number, child: Node) => {
    const prevEnd = index === 0
      ? (parent.type === ELEMENT_NODE ? parent.loc?.[0]?.end : 0)
      : childEndOffset(children[index - 1]!)
    const start = child.loc?.[0]?.start
    if (prevEnd !== undefined && start !== undefined && start > prevEnd) {
      countWordsInRange(prevEnd, start)
    }
  }

  const visitChildren = (parent: Node, inHead: boolean, inBody: boolean, inHidden: boolean, inPreview: boolean) => {
    if (!("children" in parent) || !Array.isArray(parent.children)) return
    const children = parent.children
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!
      if (child.type === TEXT_NODE) {
        if (inBody && !inHidden) countWordsInText(child.value)
      }
      else if (child.type === ELEMENT_NODE) {
        visitElement(child, inHead, inBody, inHidden, inPreview)
      }
      else if ((child.type === COMMENT_NODE || child.type === DOCTYPE_NODE) && inBody && !inHidden) {
        countTextBeforeNonElementNode(parent, children, i, child)
      }
    }
  }

  const visitElement = (node: Node & { type: typeof ELEMENT_NODE }, inHead: boolean, inBody: boolean, inHidden: boolean, inPreview: boolean) => {
    const attrs = node.attributes
    if (collectLinks) {
      if (attrs.id) {
        const id = decodeLink(attrs.id)
        if (!ids.has(id)) ids.add(detachString(id))
      }
      if (attrs.name) {
        const name = decodeLink(attrs.name)
        if (!ids.has(name)) ids.add(detachString(name))
      }
      if (node.name === "base" && attrs.href && !base) base = decodeLink(attrs.href)
      if (node.name !== "base" && attrs.href) docLinks.push(decodeLink(attrs.href))
      if (linkSrcTags.has(node.name) && attrs.src) docLinks.push(decodeLink(attrs.src))
    }

    const tagName = node.name.toLowerCase()
    const isHidden = hiddenTagNames.has(tagName)
    if (isHidden) {
      if (inBody && !inHidden) inWord = false
      if (collectLinks && node.children.length > 0) visitChildren(node, inHead, inBody, true, inPreview)
      return
    }

    if (tagName === "head") {
      if (!inHidden && !seenHead) {
        seenHead = true
        visitChildren(node, true, false, false, false)
      }
      else if (collectLinks && node.children.length > 0) {
        visitChildren(node, false, false, true, false)
      }
      return
    }

    if (tagName === "body") {
      visitChildren(node, false, true, inHidden, inPreview)
      return
    }

    if (inHead && !inHidden) {
      if (tagName === "title" && !seenTitle) {
        seenTitle = true
        if (node.loc && node.loc.length >= 2) {
          titleRaw = html.slice(node.loc[0]!.end, node.loc[1]!.start)
        }
        else {
          let text = ""
          for (let i = 0; i < node.children.length; i += 1) {
            const c = node.children[i]!
            if (c.type === TEXT_NODE) text += c.value
          }
          titleRaw = text
        }
      }
      else if (tagName === "meta") {
        const nameAttr = getAttr(attrs, "name") ?? getAttr(attrs, "http-equiv")
        if (nameAttr !== undefined) {
          const metaName = decode(nameAttr).toLowerCase()
          if (metaName === "description" && !seenDescription) {
            seenDescription = true
            const content = getAttr(attrs, "content")
            if (content !== undefined) descriptionRaw = decode(content)
          }
          else if (metaName === "robots" && !seenRobots) {
            seenRobots = true
            const content = getAttr(attrs, "content")
            if (content !== undefined) robotsRaw = decode(content)
          }
          else if (metaName === "refresh" && !seenRefresh) {
            seenRefresh = true
            if (getAttr(attrs, "content") !== undefined) redirect = true
          }
          else if (metaName === "twitter:card" && !seenTwitterCard) {
            seenTwitterCard = true
            const content = getAttr(attrs, "content")
            if (content !== undefined) twitterCardRaw = decode(content)
          }
        }
        const propertyAttr = getAttr(attrs, "property")
        if (propertyAttr !== undefined) {
          const content = getAttr(attrs, "content")
          if (content !== undefined && decode(content).trim()) {
            openGraph.add(decode(propertyAttr).toLowerCase())
          }
        }
      }
      else if (tagName === "link" && !seenCanonical) {
        const rel = getAttr(attrs, "rel")
        if (rel !== undefined && decode(rel).toLowerCase() === "canonical") {
          seenCanonical = true
          const href = getAttr(attrs, "href")
          if (href !== undefined) canonicalRaw = decode(href)
        }
      }
    }

    let nextPreview = inPreview
    if (inBody && !inHidden) {
      if (tagName === "a") {
        const href = getAttr(attrs, "href")
        if (href !== undefined) {
          const link = appPath(decode(href), pageBase, site)
          if (link && !seoLinks.has(link)) seoLinks.add(detachString(link))
        }
      }
      else if (!inPreview && tagName.length === 2 && tagName.charCodeAt(0) === charLowerH) {
        const level = tagName.charCodeAt(1) - charZero
        if (level >= 1 && level <= 6) {
          if (level === 1) h1 += 1
          if (headingSkip === null && prevHeadingLevel > 0 && level > prevHeadingLevel + 1) {
            headingSkip = `h${prevHeadingLevel} → h${level}`
          }
          prevHeadingLevel = level
        }
      }
      if (!nextPreview && hasClassToken(getAttr(attrs, "class"), "docs-example-preview")) {
        nextPreview = true
      }
    }

    const isBlock = inBody && !inHidden && blockTagNames.has(tagName)
    if (isBlock) inWord = false
    if (node.children.length > 0) visitChildren(node, inHead, inBody, inHidden, nextPreview)
    if (isBlock) inWord = false
  }

  visitChildren(doc, false, !hasBody, false, false)

  const canonicalPath = canonicalRaw === undefined ? null : appPath(canonicalRaw, pageBase, site) ?? canonicalRaw
  const twitterCard = twitterCardRaw?.trim() || null
  const seo: DocsSeoPage = {
    path,
    title: detachString(decode(titleRaw).trim()),
    description: detachString(descriptionRaw.trim()),
    canonical: canonicalPath === null ? null : detachString(canonicalPath),
    noindex: /\bnoindex\b/i.test(robotsRaw),
    redirect,
    bytes: Buffer.byteLength(html),
    openGraphMissing: docsOpenGraphTags.filter(tag => !openGraph.has(tag)),
    twitterCard: twitterCard === null ? null : detachString(twitterCard),
    h1,
    headingSkip,
    words,
    links: [...seoLinks],
  }
  return { seo, links: { ids, links: docLinks, base } }
}

/**
 * Reads one prerendered HTML page at an app path. `origin` is the site URL with the app base, such as
 * `https://acme.dev/help`, so links and the canonical link turn into app paths too.
 */
export function readDocsSeoPage(path: string, html: string, origin: string): DocsSeoPage {
  return parseDocsSeo(path, html, origin, false).seo
}

/**
 * Parses one prerendered HTML page once to produce both its SEO audit record and its link-check document.
 */
export function readDocsSeoAndLinks(path: string, html: string, origin: string): { seo: DocsSeoPage, links: DocsLinkDocument } {
  return parseDocsSeo(path, html, origin, true)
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
      if (redirects.has(link) || endpoints.has(link)) pushGrouped(linkedFrom, link, page.path)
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
    for (const page of indexed) {
      if (page[field]) pushGrouped(groups, page[field], page.path)
    }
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
  for (const problem of problems) pushGrouped(byCode, problem.code, problem.message)
  return [...byCode].map(([code, messages]) => docsErrorDiagnostics[code]({ problems: messages }))
}

interface SiteOrigin {
  origin: string
  base: string
}

function parseSiteOrigin(origin: string): SiteOrigin {
  const site = new URL(origin || "http://docs.invalid")
  return { origin: site.origin, base: site.pathname.replace(/\/+$/, "") }
}

function simpleRootPathname(href: string): string | null {
  if (href.charCodeAt(0) !== charSlash || href.charCodeAt(1) === charSlash) return null
  let end = href.length
  let prevSlash = true
  for (let i = 1; i < href.length; i += 1) {
    const code = href.charCodeAt(i)
    if (code === charQuestion || code === charHash) {
      end = i
      break
    }
    if (!isSimplePathChar(code, prevSlash)) return null
    prevSlash = code === charSlash
  }
  return end === href.length ? href : href.slice(0, end)
}

function appPath(href: string | undefined, pageBase: URL, site: SiteOrigin): string | null {
  if (!href) return null
  const simplePath = simpleRootPathname(href)
  let pathname: string
  if (simplePath !== null) {
    pathname = simplePath
  }
  else {
    if (/^(?:[a-z][a-z\d+.-]*:(?!\/\/)|#)/i.test(href)) return null
    let url: URL
    try {
      url = new URL(href, pageBase)
    }
    catch {
      return null
    }
    if (url.origin !== site.origin) return null
    pathname = url.pathname
  }
  if (site.base && pathname !== site.base && !pathname.startsWith(`${site.base}/`)) return null
  const path = pathname.slice(site.base.length) || "/"
  return path.length > 1 ? path.replace(/\/+$/, "") : path
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " }
const linkEntities = new Map<string, string>([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", "\""], ["apos", "'"], ["nbsp", "\u00a0"]])

function decode(value: string): string {
  if (!value.includes("&")) return value
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match
    const code = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return Number.isNaN(code) ? match : String.fromCodePoint(code)
  })
}

function decodeLink(value: string): string {
  if (!value.includes("&")) return value
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, code: string) => {
    if (!code.startsWith("#")) return linkEntities.get(code.toLowerCase()) ?? entity
    const valueCode = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))
    return valueCode > 0 && valueCode <= 0x10ffff ? String.fromCodePoint(valueCode) : "\ufffd"
  })
}
