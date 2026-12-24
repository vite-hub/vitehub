import { expect, it } from "vitest"

import { buildDocsNuxtSite } from "./support/nuxt.ts"

const code = (index: number) => `LUMEN_R${String(index).padStart(4, "0")}`
const files: Record<string, string> = {
  "docs/lumen/.navigation.yml": "title: Lumen\norder: 1\n",
  "docs/lumen/index.md": "---\ntitle: Lumen\n---\nLumen.\n",
  "docs/lumen/diagnostics/index.md": "---\ntitle: Diagnostics\nnavigation.panel: true\n---\nEvery Lumen code.\n",
  ...Object.fromEntries(Array.from({ length: 300 }, (_, index) => [
    `docs/lumen/diagnostics/${code(index).toLowerCase()}.md`,
    `---\ntitle: ${code(index)}\nnavigation.group: Runtime errors\nnavigation.order: ${index + 1}\n---\nCode ${index}.\n`,
  ])),
  ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [
    `docs/lumen/diagnostics/lumen_b${String(index).padStart(4, "0")}.md`,
    `---\ntitle: LUMEN_B${String(index).padStart(4, "0")}\nnavigation.group: Build errors\n---\nBuild code ${index}.\n`,
  ])),
  "docs/lumen/events/index.md": "---\ntitle: Events\nnavigation.panel: true\n---\nEvery Lumen event.\n",
  ...Object.fromEntries(Array.from({ length: 300 }, (_, index) => [
    `docs/lumen/events/event-${String(index).padStart(4, "0")}.md`,
    `---\ntitle: Event ${index}\nnavigation.order: ${index + 1}\n---\nEvent ${index}.\n`,
  ])),
}

it("renders the links around the current page of a long panel group, and no links in a folded group", async () => {
  const { readPublic } = await buildDocsNuxtSite({
    prefix: ".tmp-panel-window-",
    content: files,
    docs: { mcp: false, ogImage: false, linkChecker: false, seoAudit: false, site: { name: "Lumen", url: "https://lumen.example.com" } },
  })
  const html = await readPublic("docs/lumen/diagnostics/lumen_r0150.html")
  const nav = /<nav[^>]*aria-label="Diagnostics pages"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? ""
  const links = (prefix: string) => [...nav.matchAll(new RegExp(`href="/docs/lumen/diagnostics/${prefix}\\d{4}"`, "g"))].length
  expect(links("lumen_r")).toBe(60)
  expect(nav).toContain('href="/docs/lumen/diagnostics/lumen_r0150"')
  expect(nav).toContain("Show all 300")
  expect(links("lumen_b")).toBe(0)
  expect(nav).toContain("Build errors")

  const eventsNav = (path: string) => readPublic(`docs/lumen/${path}.html`)
    .then(html => /<nav[^>]*aria-label="Events pages"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "")
  const eventLinks = (html: string) => [...html.matchAll(/href="\/docs\/lumen\/events\/event-\d{4}"/g)].length
  const onEvent = await eventsNav("events/event-0150")
  expect(eventLinks(onEvent)).toBe(60)
  expect(onEvent).toContain('href="/docs/lumen/events/event-0150"')
  expect(onEvent).toContain("Show all 300")
  const onOverview = await eventsNav("events")
  expect(eventLinks(onOverview)).toBe(60)
  expect(onOverview).toContain('href="/docs/lumen/events/event-0000"')
}, 240_000)
