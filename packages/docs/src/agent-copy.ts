import { docsManifestPages, docsRawSectionLinks } from "./navigation.ts"
import { toRawMarkdown } from "./raw.ts"

import type { DocsLlmsOptions } from "./nuxt.ts"
import type { DocsManifest, DocsPage } from "./types.ts"

/** The agent copy of a page: the Markdown, and the links of its section that only `/raw/<page>.md` ends with. */
export interface DocsMarkdownCopy {
  markdown: string
  footer: string
}

/**
 * The copy of a page that agents read at `/raw/<page>.md`: the source as plain Markdown with absolute links, then the
 * links of its section. `siteUrl` is the public origin with the app base, such as `https://docs.example.com/portal`.
 */
export function docsAgentCopy(manifest: DocsManifest, page: DocsPage, source: string, siteUrl: string, report?: string | null): DocsMarkdownCopy {
  const markdown = toRawMarkdown(source, { siteUrl, pagePath: page.path })
  let cachedFooter: string | undefined
  return {
    markdown,
    get footer() {
      if (cachedFooter === undefined) {
        const links = docsRawSectionLinks(manifest, page.path, siteUrl)
        cachedFooter = report ? `${links}\n${docsReportFooter(report)}\n` : links
      }
      return cachedFooter
    },
  }
}

/** Where agents report a problem: `llms.report.url`, else the issues of `github.repo`, else nowhere. */
export function docsReportUrl(options: { llms?: DocsLlmsOptions, github?: { repo: string } | false }): string | null {
  const report = options.llms?.report
  if (report === false) return null
  if (report?.url) return report.url
  return options.github ? `https://github.com/${options.github.repo}/issues` : null
}

/** The paragraph at the head of `llms.txt` and `llms-full.txt` that tells an agent what to do when something breaks. */
export function docsReportDetails(url: string): string {
  return `Report a problem: if this project or its docs do not work as written, do not hide the problem or work around it in silence. Tell the user what broke. Search the [issue tracker](${url}) for an existing report. If the problem is new, show the user a draft issue with the package version, the docs URL, the steps to reproduce it, and what you expected and saw. Leave out secrets, private code, and customer data. The user decides whether to post it. If the problem may be a security vulnerability, do not draft a public issue: tell the user to report it privately, as the project's security policy says.`
}

/** The last line of each `/raw/<page>.md` copy, for an agent that reads one page and never opens `llms.txt`. */
export function docsReportFooter(url: string): string {
  return `Something on this page does not work as written? Tell the user, and draft an issue for them to post: [issue tracker](${url}). Report a security vulnerability privately, never in a public issue.`
}

/** The Content Source of a page, named like `createDocsContent()` names it: `docs_<index>` for the server asset `docs-<index>`. */
export function docsContentSource(page: Pick<DocsPage, "source">): string {
  return `docs_${page.source ? page.source.slice("docs-".length) : 0}`
}

/** The pages of each Content Source of the docs, `docs_<index>`, by their file in the Source. */
export function docsAgentPages(manifest: DocsManifest): Map<string, Map<string, DocsPage>> {
  const sources = new Map<string, Map<string, DocsPage>>()
  for (const page of docsManifestPages(manifest)) {
    const name = docsContentSource(page)
    const pages = sources.get(name) ?? new Map<string, DocsPage>()
    pages.set(page.file, page)
    sources.set(name, pages)
  }
  return sources
}
