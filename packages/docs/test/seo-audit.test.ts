import { describe, expect, it } from "vitest"

import { checkDocsLinks } from "../src/check-links.ts"
import { docsSeoHints, docsSeoProblems, docsSitemapPaths, readDocsSeoAndLinks, readDocsSeoPage } from "../src/seo-audit.ts"
import { tempDirSync } from "./support/temp.ts"
import { join } from "node:path"

const origin = "https://acme.dev"
const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(" ")

function html(options: { title?: string, description?: string, canonical?: string, robots?: string, refresh?: boolean, og?: false, body?: string } = {}) {
  const head = [
    options.title === undefined ? "<title>Key-value storage for apps · Acme</title>" : `<title>${options.title}</title>`,
    options.description === undefined ? "<meta name=\"description\" content=\"Store small values by key, read them back from a route, and choose the driver of each host.\">" : `<meta name="description" content="${options.description}">`,
    options.canonical ? `<link rel="canonical" href="${options.canonical}">` : "",
    options.robots ? `<meta name="robots" content="${options.robots}">` : "",
    options.refresh ? "<meta http-equiv=\"refresh\" content=\"0; url=/learn\">" : "",
    options.og === false ? "" : "<meta property=\"og:title\" content=\"KV\"><meta property=\"og:type\" content=\"article\"><meta property=\"og:image\" content=\"https://acme.dev/og.png\"><meta property=\"og:url\" content=\"https://acme.dev/docs/kv\">",
  ].join("")
  return `<!DOCTYPE html><html><head>${head}</head><body>${options.body ?? `<h1>KV</h1><p>${words(200)}</p><a href="/">Home</a>`}</body></html>`
}

function page(path: string, options: Parameters<typeof html>[0] = {}) {
  return readDocsSeoPage(path, html(options), origin)
}

describe("readDocsSeoPage", () => {
  it("reads the title, the description, the headings, the text, and the app links", () => {
    const read = readDocsSeoPage("/docs/kv", html({
      title: "KV &amp; Blob · Acme",
      canonical: "https://acme.dev/docs/kv",
      body: `<nav><a href="/docs">Docs</a></nav><h1>KV</h1><h3>Skipped</h3><p>one two</p><script>const hidden = "not words"</script>`
        + `<a href="blob?x=1#top">Blob</a><a href="https://acme.dev/about/">About</a><a href="https://elsewhere.dev">Out</a><a href="mailto:a@acme.dev">Mail</a>`,
    }), origin)
    expect(read).toMatchObject({
      title: "KV & Blob · Acme",
      canonical: "/docs/kv",
      h1: 1,
      headingSkip: "h1 → h3",
      noindex: false,
      redirect: false,
      links: ["/docs", "/docs/blob", "/about"],
    })
    expect(read.words).toBe(6)
  })

  it("reads paths below the app base", () => {
    const read = readDocsSeoPage("/docs/kv", html({ canonical: "https://acme.dev/help/docs/kv", body: "<a href=\"/help/about\">About</a><a href=\"/other\">Other</a>" }), "https://acme.dev/help")
    expect(read.canonical).toBe("/docs/kv")
    expect(read.links).toEqual(["/about"])
    expect(docsSitemapPaths("<urlset><url><loc>https://acme.dev/help/docs/kv</loc></url></urlset>", "https://acme.dev/help")).toEqual(["/docs/kv"])
  })

  it("treats nested example previews as separate heading outlines", () => {
    const read = page("/docs/kv", {
      body: '<h1>Page</h1><h2>Examples</h2><div class="extra docs-example-preview"><div><h1>Demo</h1><h4>Demo heading</h4></div></div>'
        + '<div style="display:none"><div class="docs-example-preview"><h1>Inactive demo</h1></div></div><h3>Next page heading</h3>',
    })
    expect(read.h1).toBe(1)
    expect(read.headingSkip).toBeNull()
    expect(page("/docs/kv", { body: '<h1>Page</h1><div class="docs-example-preview"><h1>Demo</h1></div><h4>Invalid page heading</h4>' }).headingSkip).toBe("h1 → h4")
  })
})

describe("docsSeoProblems", () => {
  const messages = (...args: Parameters<typeof docsSeoProblems>) => docsSeoProblems(...args).map(problem => problem.message)
  const home = page("/", { title: "Acme: storage for Vite apps", description: "Acme adds storage, queues, and jobs to Vite apps, and runs the same code on Node, Cloudflare, and Vercel.", body: `<h1>Acme</h1><p>${words(200)}</p><a href="/docs/kv">KV</a><a href="/docs/blob">Blob</a>` })

  it("accepts a site whose pages pass every check", () => {
    const blob = page("/docs/blob", { title: "Blob storage for files and uploads · Acme", description: "Upload files, list them by prefix, and serve them from a route on Node, Cloudflare, and Vercel hosts." })
    expect(messages([home, page("/docs/kv"), blob], ["/", "/docs/kv", "/docs/blob"])).toEqual([])
  })

  it("names sitemap URLs that redirect or were not prerendered", () => {
    const guides = page("/guides", { refresh: true })
    expect(messages([home, page("/docs/kv"), guides], ["/", "/docs/kv", "/guides", "/playground"])).toEqual([
      "/guides is in the sitemap, but it redirects. List the page that it redirects to instead.",
      "/playground is in the sitemap, but the build did not prerender it as a page. Remove it from the sitemap, or make it a page.",
    ])
  })

  it("names pages outside the title, description, heading, and text limits", () => {
    const thin = page("/docs/thin", {
      title: "Thin",
      description: "Too short.",
      body: `<h1>One</h1><h1>Two</h1><h4>Deep</h4><p>${words(20)}</p>`,
    })
    const linked = page("/", { title: "Acme: storage for Vite apps", description: "Acme adds storage, queues, and jobs to Vite apps, and runs the same code on Node, Cloudflare, and Vercel.", body: `<h1>Acme</h1><p>${words(200)}</p><a href="/docs/thin">Thin</a>` })
    expect(messages([linked, thin], [])).toEqual([
      "/docs/thin has a title of 4 characters, \"Thin\". Keep it between 10 and 60, with `seo.title` when the heading must stay.",
      "/docs/thin has a description of 10 characters. Keep it between 70 and 160.",
      "/docs/thin has 2 h1 headings. Give it one.",
      "/docs/thin skips a heading level, h1 → h4. Go down one level at a time.",
      "/docs/thin has 23 words. Write at least 150, or merge it into another page.",
    ])
  })

  it("asks a playground page for its h1 and not for text", () => {
    const linked = page("/", { title: "Acme: storage for Vite apps", description: "Acme adds storage, queues, and jobs to Vite apps, and runs the same code on Node, Cloudflare, and Vercel.", body: `<h1>Acme</h1><p>${words(200)}</p><a href="/try">Try</a><a href="/docs/short">Short</a>` })
    const playground = page("/try", { title: "Playground for Acme apps · Acme", description: "Edit an Acme app in the browser, run it, and read the output next to the code, with no install.", body: "<p>Starting the playground</p>" })
    const short = page("/docs/short", { title: "A short page about Acme · Acme", description: "A page with too few words, which the audit names while it leaves the playground page of the site alone.", body: `<h1>Short</h1><p>${words(20)}</p>` })
    expect(messages([linked, playground, short], [], { playgrounds: ["/try"] })).toEqual([
      "/try has 0 h1 headings. Give it one.",
      "/docs/short has 21 words. Write at least 150, or merge it into another page.",
    ])
    expect(messages([linked, playground], [])).toContain("/try has 3 words. Write at least 150, or merge it into another page.")
  })

  it("gives each kind of problem a code, and one hint for each code", () => {
    const thin = page("/docs/thin", { title: "Thin", description: "Too short.", body: `<h1>One</h1><h1>Two</h1><h4>Deep</h4><p>${words(20)}</p>` })
    const problems = docsSeoProblems([home, page("/docs/kv"), thin], ["/playground"])
    expect(problems.map(problem => problem.code)).toEqual([
      "DOCS_SEO_SITEMAP_NOT_PAGE",
      "DOCS_SEO_TITLE_INVALID",
      "DOCS_SEO_DESCRIPTION_INVALID",
      "DOCS_SEO_HEADINGS_INVALID",
      "DOCS_SEO_HEADINGS_INVALID",
      "DOCS_SEO_PAGE_THIN",
      "DOCS_SEO_PAGE_UNLINKED",
    ])
    const hints = docsSeoHints(problems)
    expect(hints.map(hint => hint.code)).toEqual(["DOCS_SEO_SITEMAP_NOT_PAGE", "DOCS_SEO_TITLE_INVALID", "DOCS_SEO_DESCRIPTION_INVALID", "DOCS_SEO_HEADINGS_INVALID", "DOCS_SEO_PAGE_THIN", "DOCS_SEO_PAGE_UNLINKED"])
    expect(hints[3]!.why).toBe("Docs pages have headings that search engines flag:\n- /docs/thin has 2 h1 headings. Give it one.\n- /docs/thin skips a heading level, h1 → h4. Go down one level at a time.")
    expect(hints[3]!.docs).toBe("https://vitehub.dev/docs/docs-site/diagnostics/docs_seo_headings_invalid")
  })

  it("names pages that share a title or a description, and pages that nothing links to", () => {
    const chat = page("/docs/ui/chat")
    expect(messages([home, page("/docs/kv"), chat], [])).toEqual([
      "/docs/kv, /docs/ui/chat share the title \"Key-value storage for apps · Acme\". Give each page its own.",
      expect.stringMatching(/^\/docs\/kv, \/docs\/ui\/chat share the description "Store small values/),
      "No page links to /docs/ui/chat. Link it from the navigation, the footer, or a related page.",
    ])
  })

  it("leaves out copies: noindex pages and pages whose canonical is another page", () => {
    const lesson = page("/learn/kv", { canonical: "https://acme.dev/docs/kv" })
    const draft = page("/docs/draft", { robots: "noindex, follow", title: "Draft" })
    expect(messages([home, page("/docs/kv"), lesson, draft], [])).toEqual([])
  })

  it("names pages over the size limit, links to redirects and endpoints, and incomplete Open Graph tags", () => {
    const big = page("/docs/codes", { body: `<h1>Codes</h1><p>${words(200)}</p><table>${"<tr><td class=\"py-3 px-4 text-sm\">x</td></tr>".repeat(60_000)}</table>` })
    expect(big.bytes).toBeGreaterThan(2 * 1024 * 1024)
    const guides = page("/guides", { refresh: true })
    const links = page("/docs/links", { body: `<h1>Links</h1><p>${words(200)}</p><a href="/guides">Guides</a><a href="/mcp">MCP</a><a href="/">Home</a>` })
    const bare = page("/docs/bare", { og: false })
    expect(bare.openGraphMissing).toEqual(["og:title", "og:type", "og:image", "og:url"])
    const reordered = readDocsSeoPage("/docs/reordered", html({ og: false }).replace("</head>", '<meta content="KV" property="og:title"><meta content="article" property="og:type"><meta content="https://acme.dev/og.png" property="og:image"><meta property="og:url" content=""></head>'), origin)
    expect(reordered.openGraphMissing).toEqual(["og:url"])
    const problems = messages([home, big, guides, links, bare], [], { endpoints: ["/mcp"] })
    expect(problems).toContain("/docs/codes has 2.7 MB of HTML, and Googlebot reads only the first 2.0 MB. Split the page, or show long lists with a component that renders less markup than a Markdown table.")
    expect(problems).toContain("/docs/links link to /guides, which redirects. Link to the page that it redirects to.")
    expect(problems).toContain("/docs/links link to /mcp, an endpoint that answers a browser with an error. Write the URL as code, or link to the page that explains it.")
    expect(problems).toContain("/docs/bare has no og:title, og:type, og:image, og:url tag, so share previews and site audits call its Open Graph tags incomplete. Pages from `useDocsSeo()` set them; an app page that writes its own head needs them too.")
  })

  it("groups links by target and skips the image and URL that a site does not have", () => {
    const guides = page("/guides", { refresh: true })
    const footer = ["a", "b", "c", "d", "e"].map(name => page(`/docs/${name}`, { body: `<h1>${name}</h1><p>${words(200)}</p><a href="/guides">Guides</a>` }))
    const problems = messages([home, guides, ...footer], [])
    expect(problems.filter(problem => problem.includes("/guides, which redirects"))).toEqual(["/docs/a, /docs/b, /docs/c and 2 more pages link to /guides, which redirects. Link to the page that it redirects to."])

    const noImage = page("/docs/plain", { og: false, body: `<h1>Plain</h1><p>${words(200)}</p><a href="/">Home</a>` })
    const card = readDocsSeoPage("/docs/plain", html({ og: false }).replace("</head>", '<meta name="twitter:card" content="summary"><meta property="og:title" content="KV"><meta property="og:type" content="article"></head>'), origin)
    expect(card.twitterCard).toBe("summary")
    expect(messages([home, card], [], { siteUrl: false }).filter(problem => problem.includes("Open Graph"))).toEqual([])
    expect(messages([home, card], []).filter(problem => problem.includes("Open Graph"))).toEqual([
      "/docs/plain has no og:url tag, so share previews and site audits call its Open Graph tags incomplete. Pages from `useDocsSeo()` set them; an app page that writes its own head needs them too.",
    ])
    expect(noImage.twitterCard).toBeNull()
  })

  it("produces identical SEO and link-check results from a single HTML parse via readDocsSeoAndLinks", () => {
    const doc = html({
      title: "KV &amp; Blob · Acme",
      canonical: "https://acme.dev/docs/kv",
      body: `<h1 id="top">KV</h1><h2>Guide</h2><div class="docs-example-preview"><h1>Demo</h1><h4>Nested</h4></div>`
        + `<p>${words(160)}</p><a href="/docs/kv#top">Top</a><a href="/missing">Missing</a>`,
    })
    const expectedSeo = readDocsSeoPage("/docs/kv", doc, origin)
    const combined = readDocsSeoAndLinks("/docs/kv", doc, origin)
    expect(combined.seo).toEqual(expectedSeo)
    expect(combined.links.ids.has("top")).toBe(true)
    expect(combined.links.links).toEqual(["https://acme.dev/docs/kv", "/docs/kv#top", "/missing"])

    const dir = tempDirSync("docs-shared-audit-", { "docs/kv.html": doc })
    const parsed = new Map([[join(dir, "docs/kv.html"), combined.links]])
    expect(() => checkDocsLinks({ dir, siteUrl: origin, parsed })).toThrow(/links to \/missing, which has no page or file/)
  })
})
