import { isStandardSchema, standardIssuePath, standardJsonSchema, standardJsonSchemaDateOptions } from "@vite-hub/internal/standard-schema"
import { withValibotJsonSchema } from "@vite-hub/internal/valibot"
import { ViteHubError } from "@vite-hub/runtime"
import { parse as parseYaml, stringify as stringifyYaml } from "yaml"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { JsonSchema } from "comark-content"
import type { ComarkReferenceFieldMeta } from "comark-content/plugins/references"
import type { ContentCollectionsRuntime } from "./collections-types.ts"
import { isPlainRecord } from "@vite-hub/internal/object"

/**
 * One frontmatter field: any Standard Schema validator, such as Zod, Valibot, ArkType, or `image()`. Plain Valibot
 * schemas need no wrapper: Content adds the JSON Schema that forms and tools read.
 */
export type ContentField = StandardSchemaV1

/** Frontmatter fields keyed by name. Each value validates one field, so validators from different libraries mix. */
export type ContentFields = Record<string, ContentField>

type OptionalKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T]
type Simplify<T> = { [K in keyof T]: T[K] } & {}
type WithOptionalKeys<T> = Simplify<{ [K in Exclude<keyof T, OptionalKeys<T>>]: T[K] } & { [K in OptionalKeys<T>]?: T[K] }>

/** Validated frontmatter: each field's output type. Fields whose output includes `undefined` are optional keys. */
export type ContentFieldsOutput<TFields extends ContentFields> = WithOptionalKeys<{
  [K in keyof TFields]: StandardSchemaV1.InferOutput<TFields[K]>
}>

/** Frontmatter accepted by `save()`: each field's input type. Fields whose input includes `undefined` are optional keys. */
export type ContentFieldsInput<TFields extends ContentFields> = WithOptionalKeys<{
  [K in keyof TFields]: StandardSchemaV1.InferInput<TFields[K]>
}>

/**
 * How a document file is stored, from its extension:
 * - `markdown`: YAML frontmatter fields and a Markdown `body` (`.md` and any other extension).
 * - `json`: one JSON object of fields, no body (`.json`).
 * - `yaml`: one YAML mapping of fields, no body (`.yaml`, `.yml`).
 */
export type ContentFormat = "markdown" | "json" | "yaml"

/**
 * How a document maps to its public URL: a root-relative pattern such as `/blog/:id`, or a function of the document.
 * A pattern replaces `:id` with the document id and `:<field>` with a text or number field. A function, or a pattern
 * whose field has no value, may return null for a document without a page. A function gets the `key` of a Source
 * file, such as `guides/start.md`.
 */
export type ContentDocumentUrl<TData = Record<string, unknown>> =
  | string
  | ((document: { id: string, data: TData, locale?: string, key?: string }) => string | null | undefined)

/** A Markdown copy: the text, or the text and a footer that only the copy at `<url>.md` ends with. */
export type ContentMarkdownCopy = string | { markdown: string, footer?: string }

/** A page that the `markdown` option of `documents()` or `singleton()` renders for agents. */
export interface ContentDocumentMarkdownPage<TData = Record<string, unknown>> {
  /** The document id, such as `2026/hello`. */
  id: string
  /** The page path, such as `/blog/2026/hello`. */
  path: string
  /** The locale of the document, in a collection with locales. */
  locale?: string
  /** The published fields. */
  data: TData
  /** The published Markdown body, as it is stored. */
  body: string
  /** The `seo()` title, else the title field. */
  title?: string
  /** The `seo()` description, else the `description` field. */
  description?: string
  /** The public origin, such as `https://example.com`, when it is known. */
  site?: string
}

export interface DocumentsOptions<TFields extends ContentFields> {
  /**
   * Workspace glob for the collection's files, such as `posts/**\/*.md` or `authors/*.json`. The part before the first
   * wildcard is the collection folder; a document id is the path below it without the extension
   * (`posts/2026/hello.md` → `2026/hello`). The extension sets the format: `.json` and `.yaml`/`.yml` store data only.
   *
   * Pass a list to take files from several folders, such as `['content/posts/**\/*.md', 'content/news/*.md']`. All globs
   * share one extension. A document id is then the path below the folder that all globs share, without the extension
   * (`content/news/launch.md` → `news/launch`), or the whole path without the extension when they share none.
   */
  path: string | readonly string[]
  /**
   * Locales of a translated collection, such as `['en', 'es']`. The first one is the source locale. The path marks the
   * locale folder with `{locale}`, such as `docs/{locale}/**\/*.md`, so `guide` is `docs/en/guide.md` in English and
   * `docs/es/guide.md` in Spanish. Reads and writes take a `locale`, and a translation records the source version it
   * was made from as `derivedFrom`.
   */
  locales?: readonly string[]
  /** Document fields: frontmatter for Markdown, the whole object for JSON and YAML. A Markdown body is always `body`. */
  fields: TFields
  /**
   * Display name, such as `Posts`. Pass `{ singular, plural }` when the plural is not the singular plus `s`, such as
   * `{ singular: 'Person', plural: 'People' }`. Defaults to the collection name in title case.
   */
  label?: string | ContentLabel
  /**
   * The string field that names a document in lists, search, and the editor title. Defaults to the first of `title`,
   * `name`, `label`, and `heading` that is a string field, then to the first required string field.
   */
  titleField?: keyof TFields & string
  /**
   * Field names that `list({ search })` matches as a case-insensitive substring. Defaults to every string field plus
   * the Markdown body.
   */
  search?: ReadonlyArray<keyof TFields & string | "body" | "id">
  /**
   * The order of `list()` and the Console list when the call gives no `sort`, such as
   * `{ field: 'date', direction: 'desc' }`. `field` names one of the fields. Defaults to id order.
   */
  sort?: { field: keyof TFields & string, direction?: "asc" | "desc" }
  /**
   * Comark components that bodies may use, keyed by tag, such as `alert` for `::alert`. Editors such as the Console
   * offer them in their insert menu. Content still stores and returns the Markdown as written.
   */
  components?: Record<string, DocumentComponent>
  /**
   * The public URL of each document, such as `/blog/:id`. Reads expose it as `document.url`; canonical links, sitemaps,
   * and previews use it, and `content.resolve(path)` maps a page back to its document with it, for an Edit button. A
   * document whose URL is null has no page. Without `url`, documents have no public URL, and `resolve()` maps the id
   * after a slash, without a trailing `/index`: `guides/index` is `/guides`, and `index` is `/`.
   */
  url?: ContentDocumentUrl<ContentFieldsOutput<TFields>>
  /**
   * The Markdown copy of a page for agents, such as `/blog/hello.md`, `llms-full.txt`, and the MCP `get-page` tool, when
   * the page needs more than its body, such as a component written out as Markdown or an interactive block left out.
   * Return a string, or `{ markdown, footer }`: the copy at `<url>.md` ends with `footer`, and `llms-full.txt` and
   * `get-page` leave it out. Return null for a page without a copy. Content uses the result as it is. It needs `url`.
   * Defaults to the title as a heading, the description as a quote, then the body with absolute links.
   */
  markdown?: (page: ContentDocumentMarkdownPage<ContentFieldsOutput<TFields>>) => ContentMarkdownCopy | null | Promise<ContentMarkdownCopy | null>
  /**
   * How sessions edit documents together. By default one session at a time holds the edit lease of a document, and
   * writes from other callers fail with `CONTENT_LEASE_HELD`. `lease: false` lets several sessions edit at once:
   * presence still shows who is there, and `ifDigest` still guards each save.
   */
  editing?: ContentEditingOptions
}

/** The display names of a collection: one document, and the collection. */
export interface ContentLabel {
  /** Name of one document, such as `Person`. */
  singular: string
  /** Name of the collection, such as `People`. */
  plural: string
}

/** How sessions of a collection edit documents together. */
export interface ContentEditingOptions {
  /** One editor at a time per document. Defaults to true. */
  lease?: boolean
}

/** One Comark component that document bodies may use. */
export interface DocumentComponent {
  /** `block` wraps Markdown between `::alert` and `::`. `inline` sits inside text, as in `:badge[New]`. Defaults to `block`. */
  kind?: "block" | "inline"
  /** Name in insert menus. Defaults to the tag in sentence case, such as `Alert`. */
  label?: string
  /** One line that says what the component shows. */
  description?: string
  /** Props and how each round-trips through Comark attributes. `default` is what a new component starts with. */
  props?: Record<string, DocumentComponentProp>
}

/**
 * How a component prop round-trips: strings as written (`type="info"`), other types with Comark's `:` prefix. `image`
 * and `file` are strings too: editors pick them from the Media library, as for `image()` and `file()` fields.
 */
export type DocumentComponentProp =
  | { type: "string" | "number" | "boolean" | "json", default?: unknown }
  | DocumentComponentMediaProp

/**
 * A prop that holds one Media file as a string attribute, such as `icon="/media/icons/train.webp"`: the served URL of
 * the picked file, or its Blob pathname when the store is not served.
 */
export interface DocumentComponentMediaProp {
  type: "image" | "file"
  /** Named Blob Store that the picker chooses from, as in `image({ store })`. Without it, the served store. */
  store?: string
  default?: string
}

export interface SingletonOptions<TFields extends ContentFields> {
  /**
   * Workspace path of the one file, such as `settings.json`, `site.yaml`, or `pages/home.md`. The extension sets the
   * format, and the file name without it is the document id (`settings.json` → `settings`).
   */
  path: string
  /** Document fields: frontmatter for Markdown, the whole object for JSON and YAML. */
  fields: TFields
  /** Display name, such as `Site settings`. Defaults to the collection name in title case. */
  label?: string
  /**
   * The string field that names the document, such as for SEO fallbacks. Defaults like the `titleField` of
   * `documents()`. Lists and the dashboard name a singleton by its `label`.
   */
  titleField?: keyof TFields & string
  /** The public URL of the document, such as `/` or `/about`. Omit it for data without a page, such as settings. */
  url?: ContentDocumentUrl<ContentFieldsOutput<TFields>>
  /**
   * The Markdown copy of a page for agents, such as `/blog/hello.md`, `llms-full.txt`, and the MCP `get-page` tool, when
   * the page needs more than its body, such as a component written out as Markdown or an interactive block left out.
   * Return a string, or `{ markdown, footer }`: the copy at `<url>.md` ends with `footer`, and `llms-full.txt` and
   * `get-page` leave it out. Return null for a page without a copy. Content uses the result as it is. It needs `url`.
   * Defaults to the title as a heading, the description as a quote, then the body with absolute links.
   */
  markdown?: (page: ContentDocumentMarkdownPage<ContentFieldsOutput<TFields>>) => ContentMarkdownCopy | null | Promise<ContentMarkdownCopy | null>
  /**
   * How sessions edit documents together. By default one session at a time holds the edit lease of a document, and
   * writes from other callers fail with `CONTENT_LEASE_HELD`. `lease: false` lets several sessions edit at once:
   * presence still shows who is there, and `ifDigest` still guards each save.
   */
  editing?: ContentEditingOptions
}

const collectionDefinition: unique symbol = Symbol.for("vitehub.content.documents")

interface CollectionDefinitionBase<TFields extends ContentFields> {
  readonly [collectionDefinition]: true
  readonly path: string
  readonly paths: readonly string[]
  readonly fields: TFields
  readonly format: ContentFormat
  readonly url?: ContentDocumentUrl<any>
  readonly markdown?: (page: ContentDocumentMarkdownPage<any>) => ContentMarkdownCopy | null | Promise<ContentMarkdownCopy | null>
  readonly editing: { readonly lease: boolean }
  readonly label?: string
  readonly titleField?: string
}

/** A document collection definition created by `documents()`. */
export interface DocumentsDefinition<TFields extends ContentFields = ContentFields> extends CollectionDefinitionBase<TFields> {
  readonly kind: "documents"
  /** Name of one document from `label: { singular }`, when the definition sets one. */
  readonly singularLabel?: string
  /** Locales from `locales`, source locale first. `paths` then lists the globs of each locale in this order. */
  readonly locales?: readonly string[]
  /** The globs with `{locale}`, as the definition wrote them, when the collection has locales. */
  readonly localePaths?: readonly string[]
  readonly search?: ReadonlyArray<string>
  readonly sort?: { readonly field: string, readonly direction: "asc" | "desc" }
  readonly components?: Readonly<Record<string, DocumentComponent>>
}

/** A singleton definition created by `singleton()`: one document at a fixed path, such as site settings. */
export interface SingletonDefinition<TFields extends ContentFields = ContentFields> extends CollectionDefinitionBase<TFields> {
  readonly kind: "singleton"
}

/** Any entry of `defineContent({ collections })`. */
export type ContentCollectionDefinition<TFields extends ContentFields = ContentFields> = DocumentsDefinition<TFields> | SingletonDefinition<TFields>

function definitionFields<TFields extends ContentFields>(helper: string, path: string, fields: TFields): TFields {
  if (Object(fields) !== fields || Array.isArray(fields)) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_FIELDS_INVALID({ problem: `${helper}(${JSON.stringify(path)}) requires fields: a record of Standard Schema validators.` })
  }
  const checked: Record<string, ContentField> = {}
  for (const [name, field] of Object.entries(fields)) {
    if (!isStandardSchema(field)) {
      throw contentErrorDiagnostics.CONTENT_DOCUMENTS_FIELDS_INVALID({ problem: `${helper}(${JSON.stringify(path)}) field ${JSON.stringify(name)} must be a Standard Schema validator, such as z.string() or v.string().` })
    }
    checked[name] = withValibotJsonSchema(field)
  }
  // SAFETY: Each field keeps its validator and types; plain Valibot schemas only gain JSON Schema conversion.
  return checked as TFields
}

/**
 * Define an editable collection of documents with validated fields. Markdown files keep fields in YAML frontmatter
 * above a body; `.json` and `.yaml` files are data only.
 *
 * @example
 * documents({
 *   path: 'posts/**\/*.md',
 *   fields: { title: z.string(), date: z.coerce.date(), tags: z.array(z.string()).default([]) },
 * })
 */
export function documents<const TFields extends ContentFields>(options: DocumentsOptions<TFields>): DocumentsDefinition<TFields> {
  if (Object(options) !== options) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_OPTIONS_INVALID({ problem: "documents() requires { path, fields }." })
  const globs = ([] as string[]).concat(options.path)
  if (!globs.length || globs.some(glob => String(glob) !== glob || !glob)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: "documents() requires a path glob such as 'posts/**/*.md', or a list of them." })
  if (new Set(globs).size !== globs.length) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `documents() paths ${JSON.stringify(globs)} list a glob twice.` })
  for (const glob of globs) {
    if (!/[*?]/.test(glob)) {
      throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `documents() path ${JSON.stringify(glob)} has no wildcard. Use singleton({ path: ${JSON.stringify(glob)} }) for one document, or a glob such as 'posts/*.md'.` })
    }
  }
  const display = globs.join(", ")
  const locales = localesOption(display, globs, options.locales)
  const concrete = locales ? locales.flatMap(locale => localeGlobs(globs, locale)) : globs
  const compiled = compileDocumentsPath(concrete)
  const fields = definitionFields("documents", display, options.fields)
  if (locales && Object.hasOwn(fields, "derivedFrom")) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_FIELD_RESERVED({ path: display })
  }
  if (options.search !== undefined && (!Array.isArray(options.search) || options.search.some(field => String(field) !== field))) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_OPTIONS_INVALID({ problem: `documents(${JSON.stringify(display)}) search must be a list of field names.` })
  }
  const sort = sortOption(display, options.sort, options.fields)
  assertUrl("documents", display, options.url, options.fields, locales !== undefined)
  const definition: { -readonly [K in keyof DocumentsDefinition<TFields>]: DocumentsDefinition<TFields>[K] } = {
    [collectionDefinition]: true,
    kind: "documents",
    fields,
    format: compiled.format,
    path: display,
    paths: [...concrete],
    editing: editingOptions("documents", display, options.editing),
  }
  if (locales) {
    definition.locales = locales
    definition.localePaths = [...globs]
  }
  if (options.search) definition.search = [...options.search]
  if (sort) definition.sort = sort
  if (options.components !== undefined) definition.components = documentComponents(display, options.components)
  if (options.url !== undefined) definition.url = options.url
  const markdown = markdownOption("documents", display, options.markdown, options.url)
  if (markdown) definition.markdown = markdown
  const label = labelOption("documents", display, options.label, true)
  if (label?.plural) definition.label = label.plural
  if (label?.singular) definition.singularLabel = label.singular
  const titleField = titleFieldOption("documents", display, options.titleField, options.fields)
  if (titleField) definition.titleField = titleField
  return definition
}

const localeTag = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/

function localesOption(display: string, globs: readonly string[], value: unknown): readonly string[] | undefined {
  const where = `documents(${JSON.stringify(display)})`
  if (value === undefined) {
    if (globs.some(glob => glob.includes("{locale}"))) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LOCALES_INVALID({ problem: `${where} path uses {locale}, so it needs locales, such as locales: ['en', 'es'].` })
    return
  }
  if (!Array.isArray(value) || !value.length || value.some(locale => String(locale) !== locale || !localeTag.test(locale))) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LOCALES_INVALID({ problem: `${where} locales must be a non-empty list of locale tags, such as ['en', 'es']. The first one is the source locale.` })
  }
  if (new Set(value).size !== value.length) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LOCALES_INVALID({ problem: `${where} locales ${JSON.stringify(value)} list a locale twice.` })
  for (const glob of globs) {
    const segments = glob.replace(/^\.?\/+/, "").split("/")
    const at = segments.indexOf("{locale}")
    const wildcard = segments.findIndex(segment => /[*?]/.test(segment))
    if (at < 0 || segments.lastIndexOf("{locale}") !== at || at > wildcard || segments.some((segment, index) => index !== at && segment.includes("{locale}"))) {
      throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LOCALES_INVALID({ problem: `${where} path ${JSON.stringify(glob)} must have {locale} once, as a whole folder before the first wildcard, such as 'docs/{locale}/**/*.md'.` })
    }
  }
  const folders = globs.map((glob) => {
    const segments = glob.replace(/^\.?\/+/, "").split("/")
    return segments.slice(0, segments.findIndex(segment => /[*?]/.test(segment))).join("/")
  })
  if (!commonBase(folders).split("/").includes("{locale}")) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LOCALES_INVALID({ problem: `${where} paths must share the folder that holds {locale}, such as 'docs/{locale}/guides/*.md' and 'docs/{locale}/blog/*.md', so a document keeps its id in every locale.` })
  }
  return Object.freeze([...value])
}

/** The globs of one locale: `{locale}` replaced by the locale tag. */
export function localeGlobs(globs: readonly string[], locale: string): string[] {
  return globs.map(glob => glob.replace("{locale}", locale))
}

function labelOption(helper: string, path: string, value: unknown, plural: boolean): Partial<ContentLabel> | undefined {
  if (value === undefined) return
  const text = (entry: unknown) => String(entry) === entry && entry.trim() ? entry.trim() : undefined
  if (text(value)) return { plural: text(value) }
  const singular = plural && value !== null && Object(value) === value ? text(Reflect.get(Object(value), "singular")) : undefined
  const many = plural && value !== null && Object(value) === value ? text(Reflect.get(Object(value), "plural")) : undefined
  if (singular && many) return { singular, plural: many }
  throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LABEL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) label must be a non-empty string${plural ? " or { singular, plural }, such as { singular: 'Person', plural: 'People' }" : ""}.` })
}

function titleFieldOption(helper: string, path: string, value: unknown, fields: ContentFields): string | undefined {
  if (value === undefined) return
  if (String(value) !== value || !Object.hasOwn(fields, value)) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_LABEL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) titleField must name one of its fields, such as 'title'.` })
  }
  return value
}

function sortOption(path: string, value: unknown, fields: ContentFields): { field: string, direction: "asc" | "desc" } | undefined {
  if (value === undefined) return
  const field: unknown = Object(value) === value ? Reflect.get(Object(value), "field") : undefined
  const direction: unknown = Object(value) === value ? Reflect.get(Object(value), "direction") : undefined
  if (String(field) !== field || !Object.hasOwn(fields, field)) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_SORT_INVALID({ problem: `documents(${JSON.stringify(path)}) sort.field must name one of its fields, such as 'date'.` })
  }
  if (direction !== undefined && direction !== "asc" && direction !== "desc") {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_SORT_INVALID({ problem: `documents(${JSON.stringify(path)}) sort.direction must be 'asc' or 'desc'.` })
  }
  return { field, direction: direction ?? "asc" }
}

const componentTag = /^[a-z][a-z0-9-]*$/
const componentPropTypes: ReadonlyArray<DocumentComponentProp["type"]> = ["string", "number", "boolean", "json", "image", "file"]

function isComponentPropType(value: unknown): value is DocumentComponentProp["type"] {
  return componentPropTypes.some(type => type === value)
}

function documentComponents(path: string, components: unknown): Record<string, DocumentComponent> {
  const where = `documents(${JSON.stringify(path)}) components`
  if (Object(components) !== components || Array.isArray(components)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where} must be a record of component definitions keyed by tag, such as { alert: {} }.` })
  const result: Record<string, DocumentComponent> = {}
  for (const [tag, value] of Object.entries(Object(components))) {
    if (!componentTag.test(tag)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}: ${JSON.stringify(tag)} must be a lowercase Comark tag, such as alert or call-out.` })
    if (Object(value) !== value || Array.isArray(value)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag} must be an object, such as { kind: 'block' }.` })
    const kind: unknown = Reflect.get(Object(value), "kind")
    if (kind !== undefined && kind !== "block" && kind !== "inline") throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.kind must be 'block' or 'inline'.` })
    const component: DocumentComponent = { kind: kind === "inline" ? "inline" : "block" }
    for (const key of ["label", "description"] as const) {
      const text: unknown = Reflect.get(Object(value), key)
      if (text === undefined) continue
      if (String(text) !== text) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.${key} must be a string.` })
      component[key] = text
    }
    const props: unknown = Reflect.get(Object(value), "props")
    if (props !== undefined) {
      if (Object(props) !== props || Array.isArray(props)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props must be a record such as { type: { type: 'string' } }.` })
      component.props = {}
      for (const [name, prop] of Object.entries(Object(props))) {
        const type: unknown = Reflect.get(Object(prop), "type")
        if (!isComponentPropType(type)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.type must be string, number, boolean, json, image, or file.` })
        const fallback: unknown = Reflect.get(Object(prop), "default")
        const store: unknown = Reflect.get(Object(prop), "store")
        if (type === "image" || type === "file") {
          const entry: DocumentComponentMediaProp = { type }
          if (store !== undefined) {
            if (String(store) !== store || !store) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.store must be a Blob Store name, such as 'media'.` })
            entry.store = store
          }
          if (fallback !== undefined) {
            if (String(fallback) !== fallback) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.default must be a string, such as a Blob pathname.` })
            entry.default = fallback
          }
          component.props[name] = entry
          continue
        }
        if (store !== undefined) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_COMPONENTS_INVALID({ problem: `${where}.${tag}.props.${name}.store needs type 'image' or 'file'.` })
        const entry: DocumentComponentProp = { type }
        if (fallback !== undefined) entry.default = JSON.parse(JSON.stringify(fallback))
        component.props[name] = entry
      }
    }
    result[tag] = component
  }
  return result
}

/**
 * Define a singleton: one editable document at a fixed path, such as site settings. It has the same drafts, publishing,
 * history, and validation as a `documents()` collection, without a list.
 *
 * @example
 * singleton({
 *   path: 'settings.json',
 *   fields: { title: z.string(), description: z.string().optional(), social: z.array(z.url()).default([]) },
 * })
 */
export function singleton<const TFields extends ContentFields>(options: SingletonOptions<TFields>): SingletonDefinition<TFields> {
  if (Object(options) !== options) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_OPTIONS_INVALID({ problem: "singleton() requires { path, fields }." })
  if (String(options.path) !== options.path || !options.path) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: "singleton() requires a file path such as 'settings.json'." })
  const compiled = compileSingletonPath(options.path)
  const fields = definitionFields("singleton", options.path, options.fields)
  assertUrl("singleton", options.path, options.url, options.fields)
  const definition: { -readonly [K in keyof SingletonDefinition<TFields>]: SingletonDefinition<TFields>[K] } = {
    [collectionDefinition]: true,
    kind: "singleton",
    fields,
    format: compiled.format,
    path: compiled.path,
    paths: [compiled.path],
    editing: editingOptions("singleton", options.path, options.editing),
  }
  if (options.url !== undefined) definition.url = options.url
  const markdown = markdownOption("singleton", options.path, options.markdown, options.url)
  if (markdown) definition.markdown = markdown
  const label = labelOption("singleton", options.path, options.label, false)
  if (label?.plural) definition.label = label.plural
  const titleField = titleFieldOption("singleton", options.path, options.titleField, options.fields)
  if (titleField) definition.titleField = titleField
  return definition
}

function editingOptions(helper: string, path: string, editing: unknown): { readonly lease: boolean } {
  if (editing === undefined) return Object.freeze({ lease: true })
  const lease: unknown = editing !== null && Object(editing) === editing && !Array.isArray(editing) ? Reflect.get(Object(editing), "lease") : null
  if (lease !== undefined && lease !== true && lease !== false) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_OPTIONS_INVALID({ problem: `${helper}(${JSON.stringify(path)}) editing must be { lease?: boolean }.` })
  }
  return Object.freeze({ lease: lease !== false })
}

function markdownOption<TOption>(helper: string, path: string, value: TOption | undefined, url: unknown): TOption | undefined {
  if (value === undefined) return
  if (!(value instanceof Function)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_URL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) markdown must be a function that returns the Markdown copy of a page.` })
  if (url === undefined) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_URL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) markdown renders the copy of each page, so it needs a url, such as '/blog/:id'.` })
  return value
}

const urlToken = /:([A-Za-z_$][\w$]*)/g

function assertUrl(helper: string, path: string, url: unknown, fields: ContentFields, localized = false): void {
  if (url === undefined || url instanceof Function) return
  if (String(url) !== url || !url.startsWith("/") || url.startsWith("//")) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_URL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) url must be a function or a path pattern that starts with /, such as '/blog/:id'.` })
  }
  for (const [, name] of url.matchAll(urlToken)) {
    if (name === "locale" && localized) continue
    if (name !== "id" && !Object.hasOwn(fields, name!)) {
      throw contentErrorDiagnostics.CONTENT_DOCUMENTS_URL_INVALID({ problem: `${helper}(${JSON.stringify(path)}) url ${JSON.stringify(url)} uses :${name}, which is neither :id${localized ? ", :locale," : ""} nor a field.` })
    }
  }
}

/**
 * Whether `url` is a pattern whose only placeholders are `:id`, and `:locale` in a collection with locales, so a
 * document's URL needs no read of the document. Without locales, `:locale` is a field.
 */
export function contentUrlNeedsOnlyId(url: ContentDocumentUrl<any>, localized: boolean): boolean {
  return String(url) === url && [...url.matchAll(urlToken)].every(([, name]) => name === "id" || (localized && name === "locale"))
}

/**
 * Resolve the public URL of a document from its definition, or null when it has none. Pattern values are encoded per
 * path segment, so an id such as `2026/hello` keeps its slash. In a collection with locales, `:locale` is the locale
 * of the document; a pattern without `:locale` puts `/<locale>` before the URL of every locale but the source locale.
 */
export function contentDocumentUrl(
  url: ContentDocumentUrl<any> | undefined,
  document: { id: string, data: Record<string, unknown>, locale?: string, key?: string },
  sourceLocale?: string,
): string | null {
  if (url === undefined) return null
  if (String(url) === url && document.locale !== undefined && ![...url.matchAll(urlToken)].some(([, name]) => name === "locale") && document.locale !== sourceLocale) {
    const resolved = contentDocumentUrl(url, { id: document.id, data: document.data })
    return resolved === null ? null : `/${document.locale}${resolved === "/" ? "" : resolved}`
  }
  if (url instanceof Function) {
    const result: unknown = url({ id: document.id, data: document.data, ...document.locale === undefined ? {} : { locale: document.locale }, ...document.key === undefined ? {} : { key: document.key } })
    if (result === null || result === undefined) return null
    if (String(result) !== result || !result.startsWith("/") || result.startsWith("//")) {
      throw contentErrorDiagnostics.CONTENT_DOCUMENTS_URL_INVALID({ problem: `Content url() must return a path that starts with /, or null, received ${JSON.stringify(result)} for ${JSON.stringify(document.id)}.` })
    }
    return result
  }
  let missing = false
  const resolved = url.replace(urlToken, (_match, name: string) => {
    const value = name === "id" ? document.id : name === "locale" && document.locale !== undefined ? document.locale : document.data[name]
    if (String(value) !== value && !Number.isFinite(value)) {
      missing = true
      return ""
    }
    return String(value).split("/").map(encodeURIComponent).join("/")
  })
  return missing ? null : resolved
}

export function isContentCollectionDefinition(value: unknown): value is ContentCollectionDefinition {
  return value !== null && Object(value) === value && Reflect.get(Object(value), collectionDefinition) === true
}

type ContentCollectionsFactory = (...args: any[]) => any
const documentsRuntimes = new WeakMap<ContentCollectionDefinition<any>, ContentCollectionsFactory>()

export function withDocumentsRuntime<TDefinition extends ContentCollectionDefinition<any>>(definition: TDefinition, runtime: ContentCollectionsFactory): TDefinition {
  documentsRuntimes.set(definition, runtime)
  return definition
}

export function documentsRuntimeOf(definition: ContentCollectionDefinition<any>): ContentCollectionsFactory | undefined {
  return documentsRuntimes.get(definition)
}

/**
 * Accept `undefined` for a validator that has no `.optional()`, such as a Blob `image()`.
 *
 * @example
 * fields: { cover: optional(image()) }
 */
export function optional<TSchema extends StandardSchemaV1>(
  input: TSchema,
): StandardSchemaV1<StandardSchemaV1.InferInput<TSchema> | undefined, StandardSchemaV1.InferOutput<TSchema> | undefined> & StandardJSONSchemaV1 {
  if (!isStandardSchema(input)) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_FIELDS_INVALID({ problem: "optional() requires a Standard Schema validator." })
  const schema = withValibotJsonSchema(input)
  const inner = schema["~standard"]
  const project = (direction: "input" | "output") => (options: StandardJSONSchemaV1.Options) => standardJsonSchema(schema, direction, options.target, options.libraryOptions) ?? {}
  return {
    "~standard": {
      version: 1,
      vendor: inner.vendor,
      validate: value => value === undefined ? { value: undefined } : inner.validate(value),
      jsonSchema: { input: project("input"), output: project("output") },
    },
  }
}

export interface CompiledDocumentsPath {
  /**
   * Folder before the first wildcard, or of the single file, with a trailing slash, or "" for the Workspace root. With
   * several globs, the folder that all of them share.
   */
  base: string
  /** The folder of each glob, in definition order. Reading a revision lists these folders and no others. */
  bases: readonly string[]
  /** File extension including the dot, such as `.md`. */
  extension: string
  format: ContentFormat
  match(path: string): boolean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&")
}

/** The format a file extension stores. Extensions other than JSON and YAML are Markdown. */
export function contentFormatOf(extension: string): ContentFormat {
  const lower = extension.toLowerCase()
  if (lower === ".json") return "json"
  if (lower === ".yaml" || lower === ".yml") return "yaml"
  return "markdown"
}

function normalizeDefinitionPath(helper: string, path: string, example: string): string {
  const normalized = path.replace(/^\.?\/+/, "")
  if (/[{}[\]!()]/.test(normalized) || normalized.split("/").some(segment => !segment || segment === "." || segment === "..")) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `${helper}() path ${JSON.stringify(path)} must be a relative ${helper === "singleton" ? "file path" : "glob using only *, **, and ?"}, such as '${example}'.` })
  }
  return normalized
}

function commonBase(bases: readonly string[]): string {
  const split = bases.map(base => base.split("/").filter(Boolean))
  const shared: string[] = []
  for (const [index, segment] of (split[0] ?? []).entries()) {
    if (!split.every(parts => parts[index] === segment)) break
    shared.push(segment)
  }
  return shared.map(segment => `${segment}/`).join("")
}

/**
 * Compile a collection glob, or several. Supports `*`, `**`, and `?`; the last segment must end with `*.<extension>`,
 * and every glob of a collection has the same extension.
 */
export function compileDocumentsPath(globs: string | readonly string[]): CompiledDocumentsPath {
  const list = ([] as string[]).concat(globs)
  const compiled = list.map(compileOneGlob)
  const extension = compiled[0]!.extension
  const other = compiled.find(entry => entry.extension !== extension)
  if (other) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `documents() paths ${JSON.stringify(list)} must share one extension, but ${JSON.stringify(compiled[0]!.glob)} ends with ${JSON.stringify(extension)} and ${JSON.stringify(other.glob)} with ${JSON.stringify(other.extension)}.` })
  }
  const bases = compiled.map(entry => entry.base)
  return {
    base: commonBase(bases),
    bases,
    extension,
    format: contentFormatOf(extension),
    match: path => compiled.some(entry => entry.regex.test(path)),
  }
}

function compileOneGlob(glob: string) {
  const normalized = normalizeDefinitionPath("documents", glob, "posts/**/*.md")
  const extension = /\*(\.[\w-]+)$/.exec(normalized)?.[1]
  if (!extension) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `documents() path ${JSON.stringify(glob)} must end with one extension, such as 'posts/**/*.md'.` })
  const segments = normalized.split("/")
  const firstWildcard = segments.findIndex(segment => /[*?]/.test(segment))
  const base = segments.slice(0, firstWildcard).map(segment => `${segment}/`).join("")
  const pattern = segments.map((segment, index) => {
    if (segment === "**") return "(?:[^/]+/)*"
    const name = segment.replace(/\*+|\?|[^*?]+/g, part => part === "?" ? "[^/]" : part.startsWith("*") ? "[^/]*" : escapeRegExp(part))
    return index < segments.length - 1 ? `${name}/` : name
  }).join("")
  return { base, extension, glob, regex: new RegExp(`^${pattern}$`) }
}

/** Compile the fixed path of a singleton. Its id is the file name without the extension. */
export function compileSingletonPath(path: string): CompiledDocumentsPath & { path: string, id: string } {
  const normalized = normalizeDefinitionPath("singleton", path, "settings.json")
  if (/[*?]/.test(normalized)) {
    throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `singleton() path ${JSON.stringify(path)} must name one file. Use documents({ path: ${JSON.stringify(path)} }) for a collection.` })
  }
  const slash = normalized.lastIndexOf("/")
  const name = normalized.slice(slash + 1)
  const extension = /[^.](\.[\w-]+)$/.exec(name)?.[1]
  if (!extension) throw contentErrorDiagnostics.CONTENT_DOCUMENTS_PATH_INVALID({ problem: `singleton() path ${JSON.stringify(path)} must end with an extension, such as 'settings.json' or 'pages/home.md'.` })
  return {
    base: normalized.slice(0, slash + 1),
    bases: [normalized.slice(0, slash + 1)],
    extension,
    format: contentFormatOf(extension),
    id: name.slice(0, -extension.length),
    match: candidate => candidate === normalized,
    path: normalized,
  }
}

function segmentsOverlap(left: string, right: string): boolean {
  const queue: Array<[number, number]> = [[0, 0]]
  const seen = new Set<string>()
  while (queue.length) {
    const [i, j] = queue.shift()!
    const key = `${i},${j}`
    if (seen.has(key)) continue
    seen.add(key)
    if (i === left.length && j === right.length) return true
    if (left[i] === "*") queue.push([i + 1, j])
    if (right[j] === "*") queue.push([i, j + 1])
    if (i === left.length || j === right.length) continue
    if (left[i] === "*" && right[j] !== "*") queue.push([i, j + 1])
    else if (right[j] === "*" && left[i] !== "*") queue.push([i + 1, j])
    else if (left[i] !== "*" && (left[i] === "?" || right[j] === "?" || left[i] === right[j])) queue.push([i + 1, j + 1])
  }
  return false
}

/**
 * Whether two collection paths can name the same Workspace file. A `documents()` glob and a `singleton()` file are both
 * paths of segments; `**` matches any number of segments. `defineContent()` uses it so one file belongs to one collection.
 */
export function collectionPathsOverlap(left: Pick<ContentCollectionDefinition, "paths">, right: Pick<ContentCollectionDefinition, "paths">): boolean {
  return left.paths.some(first => right.paths.some(second => globsOverlap(first, second)))
}

function globsOverlap(left: string, right: string): boolean {
  const a = left.replace(/^\.?\/+/, "").split("/")
  const b = right.replace(/^\.?\/+/, "").split("/")
  const seen = new Set<string>()
  const walk = (i: number, j: number): boolean => {
    const key = `${i},${j}`
    if (seen.has(key)) return false
    seen.add(key)
    if (i === a.length && j === b.length) return true
    if (a[i] === "**" && (walk(i + 1, j) || (j < b.length && walk(i, j + 1)))) return true
    if (b[j] === "**" && (walk(i, j + 1) || (i < a.length && walk(i + 1, j)))) return true
    if (a[i] === "**" || b[j] === "**") return false
    return i < a.length && j < b.length && segmentsOverlap(a[i]!, b[j]!) && walk(i + 1, j + 1)
  }
  return walk(0, 0)
}

export type ContentFieldIssue = {
  /** Field name, or undefined for frontmatter that is not a YAML object. */
  field?: string
  /** Path inside the field value, such as `[0]` for the first tag. */
  path: Array<string | number>
  message: string
}

export type FieldValidation =
  | { data: Record<string, unknown>, issues?: undefined }
  | { data?: undefined, issues: ContentFieldIssue[] }

/** Validate frontmatter field by field. Keys without a field pass through to the file and are left out of `data`. */
export async function validateFields(fields: ContentFields, frontmatter: Record<string, unknown>): Promise<FieldValidation> {
  const data: Record<string, unknown> = {}
  const issues: ContentFieldIssue[] = []
  await Promise.all(Object.entries(fields).map(async ([name, field]) => {
    const value = Object.hasOwn(frontmatter, name) ? frontmatter[name] : undefined
    const result = await field["~standard"].validate(value)
    if (result.issues) {
      for (const issue of result.issues) issues.push({ field: name, message: issue.message, path: standardIssuePath(issue) })
      return
    }
    if (result.value !== undefined) data[name] = result.value
  }))
  if (issues.length) {
    const order = Object.keys(fields)
    issues.sort((left, right) => order.indexOf(left.field!) - order.indexOf(right.field!))
    return { issues }
  }
  return { data }
}

/**
 * Normalize saved frontmatter to what a reader will parse back: JSON values, with Dates and other `toJSON()` values
 * converted. Validation runs on the normalized value, so a stored file always validates. For data that is not a plain
 * object of JSON values, it returns the issue, which the save path reports as invalid content.
 */
export function normalizeFrontmatter(data: unknown): { data: Record<string, unknown> } | { issue: string } {
  if (data === undefined) return { data: {} }
  if (!isPlainRecord(data)) return { issue: "data must be a plain object of field values." }
  let normalized: unknown
  try {
    normalized = JSON.parse(JSON.stringify(data))
  }
  catch (cause) {
    return { issue: `data must be JSON-serializable: ${cause instanceof Error ? cause.message : String(cause)}` }
  }
  if (!isPlainRecord(normalized)) return { issue: "data must be a plain object of field values." }
  return { data: normalized }
}

/** Put declared fields first, in collection order, and keep the remaining fields in input order. */
export function orderFrontmatter(values: Record<string, unknown>, fields: Iterable<string>): Record<string, unknown> {
  const own = new Map(Object.entries(values))
  const ordered: Record<string, unknown> = {}
  for (const field of fields) {
    if (own.has(field)) ordered[field] = own.get(field)
  }
  return Object.assign(ordered, values)
}

/**
 * JSON Schema for the frontmatter, for forms and tools. A Zod `Date` field, such as `z.coerce.date()`, becomes a
 * `date-time` string. Fields without a Standard JSON Schema, such as plain Valibot schemas, become `{}`.
 */
export function fieldsJsonSchema(fields: ContentFields): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, field] of Object.entries(fields)) {
    const schema = standardJsonSchema(field, "input", "draft-2020-12", standardJsonSchemaDateOptions) ?? {}
    delete schema.$schema
    properties[name] = schema
    if (!acceptsUndefined(field)) required.push(name)
  }
  return required.length ? { type: "object", properties, required } : { type: "object", properties }
}

const annotationKeywords: ReadonlySet<string> = new Set(["$schema", "default", "deprecated", "description", "examples", "readOnly", "title", "writeOnly"])
const warnedUntypedFields = new Set<string>()

/** Fields whose JSON Schema has no type information, only annotations such as `default`. */
export function untypedFields(schema: Record<string, unknown>): string[] {
  const properties: unknown = schema.properties
  if (!isPlainRecord(properties)) return []
  return Object.entries(properties)
    .filter(([, value]) => !isPlainRecord(value) || Object.keys(value).every(key => annotationKeywords.has(key)))
    .map(([name]) => name)
}

/**
 * Warn once per process for each collection field whose JSON Schema is empty, because forms and tools then get no
 * hint for it, such as an async Valibot schema or a library without Standard JSON Schema.
 */
export function warnUntypedFields(collection: string, schema: Record<string, unknown>): void {
  for (const field of untypedFields(schema)) {
    const key = `${collection}\0${field}`
    if (warnedUntypedFields.has(key)) continue
    warnedUntypedFields.add(key)
    console.warn(
      `[vitehub] Content collection ${JSON.stringify(collection)} field ${JSON.stringify(field)} has no JSON Schema, so forms and tools get no hint for it. `
      + "Use a synchronous validator that has a Standard JSON Schema, such as Zod or Valibot. See https://vitehub.dev/docs/content/configure#json-schema",
    )
  }
}

function acceptsUndefined(field: ContentField): boolean {
  try {
    const result = field["~standard"].validate(undefined)
    return !(result instanceof Promise) && !result.issues
  }
  catch {
    return false
  }
}

/** Narrow a JSON Schema to the subset Comark Content reads: type, properties, required, items, and `x-content`. */
export function comarkJsonSchema(schema: unknown): JsonSchema {
  if (!isPlainRecord(schema)) return {}
  const result: JsonSchema = {}
  const type = schema.type
  if (String(type) === type || (Array.isArray(type) && type.every(entry => String(entry) === entry))) result.type = type
  if (isPlainRecord(schema.properties)) {
    result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, comarkJsonSchema(value)]))
  }
  if (Array.isArray(schema.required) && schema.required.every(entry => String(entry) === entry)) result.required = [...schema.required]
  if (isPlainRecord(schema.items)) result.items = comarkJsonSchema(schema.items)
  const meta = schema["x-content"]
  if (isPlainRecord(meta)) {
    // SAFETY: x-content is Comark's own field metadata extension; Comark interprets and validates it. Its field types come from plugins, so only the reference type is known here.
    result["x-content"] = meta as ComarkReferenceFieldMeta
  }
  return result
}

export interface ParsedDocumentFile {
  frontmatter: Record<string, unknown>
  body: string
}

export const yamlOptions = { lineWidth: 0 } as const

function yamlIssue(cause: unknown, what: string): ContentFieldIssue {
  return { message: `${what} is not valid YAML: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`, path: [] }
}

/**
 * Parse a stored file. Markdown splits YAML frontmatter from the body. JSON and YAML files are one object of fields
 * with an empty body.
 */
export function parseDocumentFile(text: string, format: ContentFormat = "markdown"): ParsedDocumentFile | { issues: ContentFieldIssue[] } {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text
  if (format === "json") {
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    }
    catch (cause) {
      return { issues: [{ message: `The file is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`, path: [] }] }
    }
    if (!isPlainRecord(parsed)) return { issues: [{ message: "A JSON document must be one object of field names to values.", path: [] }] }
    return { frontmatter: parsed, body: "" }
  }
  if (format === "yaml") {
    let parsed: unknown
    try {
      parsed = source.trim() ? parseYaml(source) : {}
    }
    catch (cause) {
      return { issues: [yamlIssue(cause, "The file")] }
    }
    if (parsed === null || parsed === undefined) parsed = {}
    if (!isPlainRecord(parsed)) return { issues: [{ message: "A YAML document must be one mapping of field names to values.", path: [] }] }
    return { frontmatter: parsed, body: "" }
  }
  const match = /^---\r?\n(?:---|([\s\S]*?)\r?\n---)[ \t]*(?:\r?\n|$)/.exec(source)
  if (!match) return { frontmatter: {}, body: source }
  let parsed: unknown
  try {
    parsed = match[1]?.trim() ? parseYaml(match[1]) : {}
  }
  catch (cause) {
    return { issues: [yamlIssue(cause, "Frontmatter")] }
  }
  if (parsed === null || parsed === undefined) parsed = {}
  if (!isPlainRecord(parsed)) return { issues: [{ message: "Frontmatter must be a YAML mapping of field names to values.", path: [] }] }
  return { frontmatter: parsed, body: source.slice(match[0].length).replace(/^\r?\n/, "") }
}

export function withComarkFrontmatter(text: string): string {
  return text.replace(/^\uFEFF?(---)(\r?\n)(?:[ \t]*\r?\n)*(---[ \t]*(?:\r?\n|$))/, "$1$2{}$2$3")
}

/**
 * Serialize fields and body in the file's format. Markdown without fields is the body alone. JSON is indented by two
 * spaces and YAML uses block style, so every field change is its own line in a diff.
 */
export function renderDocumentFile(frontmatter: Record<string, unknown>, body: string, format: ContentFormat = "markdown"): string {
  if (format === "json") return `${JSON.stringify(frontmatter, null, 2)}\n`
  if (format === "yaml") return stringifyYaml(frontmatter, yamlOptions)
  const keys = Object.keys(frontmatter).length
  if (!keys && !/^(?:\uFEFF)?---/.test(body)) return body
  return `---\n${keys ? stringifyYaml(frontmatter, yamlOptions) : ""}---\n${body ? `\n${body}` : ""}`
}

/** One document with field issues, for a `CONTENT_INVALID` that names several. */
export interface ContentInvalidDocument {
  collection: string
  id: string
  path: string
  issues: ContentFieldIssue[]
}

/**
 * A `CONTENT_INVALID` that names every invalid document of a `publish()` or `schedule()`. `details` keep the first
 * document's `collection`, `id`, `path`, and `issues`, and list all of them in `documents`.
 */
export function contentInvalidDocuments(method: "publish" | "schedule", documents: readonly ContentInvalidDocument[]): ViteHubError {
  const first = documents[0]!
  const lines = documents.flatMap(document => document.issues.map((issue) => {
    const where = [issue.field, ...issue.path].filter(segment => segment !== undefined).join(".")
    return `- ${document.collection}/${document.id}: ${where ? `${where}: ` : ""}${issue.message}`
  }))
  const count = documents.length === 1 ? "1 Content document has" : `${documents.length} Content documents have`
  return new ViteHubError("CONTENT_INVALID", `[vitehub] ${method}() ${method === "publish" ? "published" : "scheduled"} nothing: ${count} invalid fields:\n${lines.join("\n")}`, {
    details: { collection: first.collection, id: first.id, path: first.path, issues: first.issues, documents: documents.map(document => ({ ...document })) },
  })
}

/** A readable `CONTENT_INVALID` error listing every field issue. */
export function contentInvalid(collection: string, id: string, path: string, issues: ContentFieldIssue[]): ViteHubError {
  const lines = issues.map((issue) => {
    const where = [issue.field, ...issue.path].filter(segment => segment !== undefined).join(".")
    return `- ${where ? `${where}: ` : ""}${issue.message}`
  })
  return new ViteHubError("CONTENT_INVALID", `[vitehub] Content document ${JSON.stringify(`${collection}/${id}`)} is invalid:\n${lines.join("\n")}`, {
    details: { collection, id, path, issues },
  })
}

const collectionsRuntimes = new WeakMap<object, ContentCollectionsRuntime>()

export function registerContentCollectionsRuntime(runtime: object, collections: ContentCollectionsRuntime): void {
  collectionsRuntimes.set(runtime, collections)
}

export function contentCollectionsRuntimeOf(runtime: object): ContentCollectionsRuntime | undefined {
  return collectionsRuntimes.get(runtime)
}
