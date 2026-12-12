import { z } from "zod"

import type { ConnectProviderName } from "@vite-hub/web-container/connect"
import { isRecord } from "@vite-hub/internal/object"

/**
 * How a page renders. `article` is prose with an outline, `tutorial` numbers its steps, `landing` is a wide Overview,
 * and `home` is the page's own blocks at full width under the site header, without the docs sidebar, such as a
 * product home page. `playground` and `learn` fill the page with a code workspace: `playground` opens the apps of
 * `examples`, and `learn` runs the `::tutorial-step` blocks of a lesson on its `fixture`.
 */
export const docsLayouts = ["article", "tutorial", "landing", "home", "playground", "learn"] as const

export type DocsLayout = (typeof docsLayouts)[number]

/** An app of a `layout: playground` page. */
export interface DocsPlaygroundExample {
  /** The `?example=` value and the id in share links. */
  id: string
  label: string
  /** The heading of the example in the examples menu. */
  group?: string
  /** One line under the label in the examples menu and on the start screen. */
  description?: string
  /** The folder of the app, relative to the app root, such as `examples/hello`. */
  dir: string
  /** The file that the editor opens first. Defaults to the first file. */
  open?: string
  /** The path that the preview opens when the dev server is ready. Defaults to `/`. */
  preview?: string
  /**
   * Text files of `dir` that the editor does not let the reader change, such as `["model.ts"]`. Code can still change
   * them. A path that is not a text file of `dir` fails the build with `DOCS_WORKSPACE_READONLY_MISSING`.
   */
  readonly?: string[]
  /**
   * Packages of the `devDependencies` of `dir` that the snapshot installs with its `dependencies`, such as
   * `["@emulators/ai"]` for an app whose dev server loads an emulator. A name that is not in `devDependencies` fails the
   * build with `DOCS_RUNNABLE_INCLUDE_MISSING`.
   */
  include?: string[]
}

/** An output tab of a `layout: playground` page. */
export interface DocsPlaygroundTab {
  /** Names the component that draws the tab: `messages` is `app/components/playground/PlaygroundTabMessages.vue`. */
  value: string
  label: string
}

/** An account that a playground page can connect: each one takes a token in its Connect tab. */
export type DocsConnectProvider = Exclude<ConnectProviderName, "cloudflare">

const connectProviders = ["anthropic", "github", "netlify", "openai", "vercel"] as const satisfies readonly DocsConnectProvider[]

/** Navigation fields of a page. `false` keeps the page out of the sidebar. */
export type DocsPageNavigation = false | {
  /** Label in the sidebar. Defaults to the page title. */
  title?: string
  /** Position among the pages of its section. Lower comes first. */
  order?: number
  /** Sidebar group label inside the section. */
  group?: string
  /** Task lane of the page, such as `guide` or `reference`. */
  kind?: string
  /**
   * On the `index.md` of a folder inside a section: the folder becomes its own panel. The section sidebar shows one link
   * to it, and its pages show a sidebar of their own with a link back to the section.
   */
  panel?: boolean
}

/** Frontmatter of a docs page, after dotted keys such as `navigation.order` became nested objects. */
export interface DocsPageFrontmatter {
  title: string
  description?: string
  /** Text under the heading, when it differs from `description`, which stays the meta description and the llms.txt entry. */
  tagline?: string
  /** A short label above the title, such as the package that the page documents. */
  eyebrow?: string
  /** Inline Markdown at the end of the page, such as the projects that a package builds on. */
  credits?: string
  /** More words that find the page in search: a list, or one string with commas between them. */
  keywords?: string | string[]
  icon?: string
  layout?: DocsLayout
  landingTemplate?: "v2"
  /** Tutorials only. Complete applications sort before shorter quickstarts. */
  tutorial?: "project" | "quickstart"
  /** Tutorials only. Shows the file tree and code of the current step beside the prose. */
  codePanel?: boolean
  /**
   * `false` hides the navigation sidebar on this page. `"collapsed"` shows a narrow strip instead, with a button that opens
   * the sidebar, for a page that needs the width, such as a playground. Code panel tutorials start collapsed.
   */
  sidebar?: boolean | "collapsed"
  /** `false` hides the "On this page" outline. */
  toc?: boolean
  navigation?: DocsPageNavigation
  /** `layout: playground` only. The apps that the workspace opens, in menu order. */
  examples?: DocsPlaygroundExample[]
  /** `layout: playground` only. More output tabs after the tabs of the runner. */
  tabs?: DocsPlaygroundTab[]
  /**
   * `layout: playground` only. A module, relative to the app root, such as `app/playground/render.ts`, whose default
   * export renders the files to HTML in the page. Without it, the examples run in a WebContainer.
   */
  render?: string
  /**
   * `layout: playground` without `render`. The accounts that the reader can connect in a Connect tab, such as
   * `[github, vercel]`. A credential stays in the browser tab and reaches the app as an environment variable.
   */
  connect?: DocsConnectProvider[]
  /**
   * `layout: playground` without `render`. Static environment variables for the dev server, such as a demo
   * `VITEHUB_ADMIN_CLAIM` hash. The page ships them to every reader, so never put a secret here. A Connect token with
   * the same name overrides a value.
   */
  env?: Record<string, string>
  /**
   * `layout: playground` without `render`. `true` shows the start screen before the app boots, `false` boots the open
   * example at once. Defaults to `true` for a page with more than one example.
   */
  start?: boolean
  /** `playground` and `learn` without `render`. The port of the dev server of the app. Defaults to `3000`. */
  port?: number
  /** `layout: learn` only. The folder of the app after the last step, in the `docs.runnable.fixtures` folder. */
  fixture?: string
  /** `layout: learn` only. Where the step text goes: `side` in a column beside the code (the default), or `top` over it. */
  guide?: "top" | "side"
  /**
   * `layout: learn` only. The URL of the docs page whose `::tutorial-step` blocks are the steps, such as
   * `/docs/getting-started/first-agent`. Defaults to this page, so the steps can live in the page itself.
   */
  lesson?: string
  /** `layout: learn` only. The path that the preview opens when the dev server is ready. Defaults to `/`. */
  preview?: string
  /**
   * Search and share fields, when they differ from the page's own. `image` is the share image: a path in `public/` or a
   * URL, or `false` for none. Without it the build renders one from the title and description. `index: false` asks
   * search engines not to index the page and leaves it out of the sitemap, llms.txt, the site search, and the prerender.
   * The server renders it on request.
   */
  seo?: { title?: string, description?: string, image?: string | false, index?: boolean }
}

/**
 * Frontmatter of a docs page as the file stores it. Pages may write nested objects or dotted keys, such as
 * `navigation.order: 2`. YAML keeps a dotted key as one key, so each one is a field of its own.
 */
export interface DocsPageFile extends DocsPageFrontmatter {
  "navigation.title"?: string
  "navigation.order"?: number
  "navigation.group"?: string
  "navigation.kind"?: string
  "navigation.panel"?: boolean
  "seo.title"?: string
  "seo.description"?: string
  "seo.image"?: string | false
  "seo.index"?: boolean
}

/** `.navigation.yml` of a section folder. */
export interface DocsSectionFile {
  title?: string
  icon?: string
  order?: number
  /** Catalog group of the section. `categories` in the docs options orders the groups. */
  category?: string
  /** Rail group of the section: sections of one group share one rail item and one sidebar. */
  group?: string
  /** Folds each page group of the sidebar until the reader opens it. The group of the current page opens itself. */
  fold?: boolean
  /** Ids of sections listed under Related in this section's sidebar. */
  related?: string[]
}

type Fields<T> = { [K in keyof T]-?: z.ZodType<T[K]> }

const navigationFields: Fields<Exclude<DocsPageNavigation, false>> = {
  title: z.string().optional(),
  order: z.number().optional(),
  group: z.string().optional(),
  kind: z.string().optional(),
  panel: z.boolean().optional(),
}

const seoFields: Fields<NonNullable<DocsPageFrontmatter["seo"]>> = {
  title: z.string().optional(),
  description: z.string().optional(),
  image: z.union([z.string(), z.literal(false)]).optional(),
  index: z.boolean().optional(),
}

const exampleFields: Fields<DocsPlaygroundExample> = {
  id: z.string().regex(/^[\w-]+$/, "Use letters, digits, `-`, or `_`"),
  label: z.string(),
  group: z.string().optional(),
  description: z.string().optional(),
  dir: z.string(),
  open: z.string().optional(),
  preview: z.string().startsWith("/").optional(),
  readonly: z.array(z.string()).optional(),
  include: z.array(z.string()).optional(),
}

const pageFields: Fields<DocsPageFrontmatter> = {
  title: z.string(),
  description: z.string().optional(),
  tagline: z.string().optional(),
  eyebrow: z.string().optional(),
  credits: z.string().optional(),
  keywords: z.union([z.string(), z.array(z.string())]).optional(),
  icon: z.string().optional(),
  layout: z.enum(docsLayouts).optional(),
  landingTemplate: z.literal("v2").optional(),
  tutorial: z.enum(["project", "quickstart"]).optional(),
  codePanel: z.boolean().optional(),
  sidebar: z.union([z.boolean(), z.literal("collapsed")]).optional(),
  toc: z.boolean().optional(),
  navigation: z.union([z.literal(false), z.strictObject(navigationFields)]).optional(),
  seo: z.strictObject(seoFields).optional(),
  examples: z.array(z.strictObject(exampleFields)).optional(),
  tabs: z.array(z.strictObject({ value: z.string().regex(/^[a-z][\w-]*$/i, "Use letters, digits, `-`, or `_`, starting with a letter"), label: z.string() })).optional(),
  render: z.string().optional(),
  connect: z.array(z.enum(connectProviders)).min(1).optional(),
  env: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/, "Use an environment variable name, such as `VITEHUB_ADMIN_CLAIM`"), z.string()).optional(),
  start: z.boolean().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  fixture: z.string().optional(),
  guide: z.enum(["top", "side"]).optional(),
  lesson: z.string().startsWith("/").optional(),
  preview: z.string().startsWith("/").optional(),
}

const layoutFields = {
  examples: ["playground"],
  tabs: ["playground"],
  render: ["playground"],
  connect: ["playground"],
  env: ["playground"],
  start: ["playground"],
  port: ["playground", "learn"],
  fixture: ["learn"],
  guide: ["learn"],
  lesson: ["learn"],
  preview: ["learn"],
} as const satisfies Partial<Record<keyof DocsPageFrontmatter, readonly DocsLayout[]>>

function checkLayoutFields(page: DocsPageFrontmatter, context: z.RefinementCtx) {
  const layout = page.layout ?? "article"
  for (const [field, layouts] of Object.entries(layoutFields)) {
    if (page[field as keyof typeof layoutFields] === undefined || (layouts as readonly string[]).includes(layout)) continue
    context.addIssue({ code: "custom", path: [field], message: `Only a page with \`layout: ${layouts.join("` or `layout: ")}\` reads \`${field}\`` })
  }
  if (layout === "playground") {
    if (!page.examples?.length) context.addIssue({ code: "custom", path: ["examples"], message: "A playground page needs at least one example" })
    const ids = new Set<string>()
    for (const [index, example] of (page.examples ?? []).entries()) {
      if (ids.has(example.id)) context.addIssue({ code: "custom", path: ["examples", index, "id"], message: `Two examples have the id \`${example.id}\`` })
      ids.add(example.id)
    }
    if (page.render !== undefined && page.port !== undefined) context.addIssue({ code: "custom", path: ["port"], message: "A `render` page runs in the browser page and has no dev server port" })
    if (page.render !== undefined && page.start !== undefined) context.addIssue({ code: "custom", path: ["start"], message: "A `render` page boots no app, so it has no start screen" })
    if (page.render !== undefined && page.connect !== undefined) context.addIssue({ code: "custom", path: ["connect"], message: "A `render` page runs no app, so it has no accounts to connect" })
    if (page.render !== undefined && page.env !== undefined) context.addIssue({ code: "custom", path: ["env"], message: "A `render` page runs no dev server, so it has no environment variables" })
  }
  if (layout === "learn" && page.fixture === undefined) context.addIssue({ code: "custom", path: ["fixture"], message: "A learn page needs the `fixture` folder of its app" })
}

/**
 * Frontmatter fields of a docs page as files store them, one Standard Schema per field. `docsCollection()` passes them
 * to `documents()`, so the Console editor validates the same values that the build validates, and a save writes
 * dotted keys back as dotted keys.
 */
export const docsPageFields: Fields<DocsPageFile> = {
  ...pageFields,
  "navigation.title": navigationFields.title,
  "navigation.order": navigationFields.order,
  "navigation.group": navigationFields.group,
  "navigation.kind": navigationFields.kind,
  "navigation.panel": navigationFields.panel,
  "seo.title": seoFields.title,
  "seo.description": seoFields.description,
  "seo.image": seoFields.image,
  "seo.index": seoFields.index,
}

/**
 * The build validates frontmatter with this schema after `docsFrontmatter()` expanded its dotted keys. It also checks
 * that the workspace fields sit on the layouts that read them.
 */
export const docsPageSchema: z.ZodType<DocsPageFrontmatter> = z.strictObject(pageFields).superRefine(checkLayoutFields)

export const docsSectionSchema: z.ZodType<DocsSectionFile> = z.strictObject({
  title: z.string().optional(),
  icon: z.string().optional(),
  order: z.number().optional(),
  category: z.string().optional(),
  group: z.string().optional(),
  fold: z.boolean().optional(),
  related: z.array(z.string()).optional(),
})

/** YAML keys such as `navigation.order: 2` become nested objects, as Markdown frontmatter writers expect. */
export function expandDottedKeys(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    const parts = key.split(".")
    let target = output
    for (const part of parts.slice(0, -1)) {
      const next = target[part]
      target = isRecord(next) ? next : (target[part] = {})
    }
    target[parts.at(-1)!] = value
  }
  return output
}

/**
 * Frontmatter with its dotted keys expanded. `navigation: false` hides the page even when dotted keys such as
 * `navigation.title` also set fields.
 */
export function docsFrontmatter(input: Record<string, unknown>): Record<string, unknown> {
  const expanded = expandDottedKeys(input)
  if (input.navigation === false) expanded.navigation = false
  return expanded
}
