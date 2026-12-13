import { describe, expect, it } from "vitest"

import {
  consoleDocumentSlug,
  consoleFieldIssues,
  consoleInvalidDocument,
  consoleListQuery,
  consoleListQueryFor,
  consolePublishMismatches,
  consoleSingularLabel,
  groupConsoleRevisionRuns,
  groupConsoleRevisions,
  isConsoleDocumentId,
  parseConsoleListQuery,
  rememberConsoleListQuery,
} from "../src/console/runtime/client/documents.ts"
import {
  compactConsoleFieldValues,
  consoleEnumControl,
  consoleEnumListValue,
  consoleFieldIssueMessage,
  consoleItemTitle,
  consoleOwn,
  consoleFieldLabel,
  consolePairedFields,
  consoleFieldValueIssue,
  consoleHexColor,
  consoleSchemaDefaults,
  consoleSchemaItemValue,
  consoleTextInputAttributes,
  consoleValueParts,
  consoleValueSummary,
  describeConsoleSchemaFields,
  groupConsoleFieldIssues,
  humanizeConsoleFieldIssues,
} from "../src/console/runtime/client/schema-form.ts"
import { ConsoleRequestError } from "../src/console/runtime/client/request.ts"

const posts = {
  type: "object",
  properties: {
    title: { type: "string", minLength: 1 },
    summary: { type: "string", maxLength: 500, description: "Shown in lists." },
    date: { type: "string", format: "date-time" },
    publishedOn: { type: "string", format: "date" },
    category: { type: "string", enum: ["guide", "release"], default: "guide" },
    tags: { type: "array", items: { type: "string" }, default: [] },
    featured: { type: "boolean", default: false },
    readingTime: { type: "integer", minimum: 1 },
    rating: { anyOf: [{ type: "number" }, { type: "null" }] },
    author: { type: "object", properties: { name: { type: "string" }, url: { type: "string", format: "uri" } }, required: ["name"] },
    cover: { type: "object", properties: { pathname: { type: "string" } }, required: ["pathname"], "x-vitehub-blob": { kind: "image", store: "media" } },
    links: { type: "array", items: { type: "object" } },
    social: { type: "array", items: { type: "string", format: "uri" } },
    days: { type: "array", items: { type: "string", format: "date" } },
    extra: {},
  },
  required: ["title", "date"],
}

describe("Console schema form model", () => {
  it("maps JSON Schema properties to form fields", () => {
    const fields = describeConsoleSchemaFields(posts)
    expect(fields.map(field => [field.name, field.kind, field.required])).toEqual([
      ["title", "string", true],
      ["summary", "text", false],
      ["date", "date-time", true],
      ["publishedOn", "date", false],
      ["category", "enum", false],
      ["tags", "string-list", false],
      ["featured", "boolean", false],
      ["readingTime", "integer", false],
      ["rating", "number", false],
      ["author", "object", false],
      ["cover", "blob", false],
      ["links", "json", false],
      ["social", "string-list", false],
      ["days", "list", false],
      ["extra", "json", false],
    ])
    expect(fields.find(field => field.name === "category")?.enum).toEqual(["guide", "release"])
    expect(fields.find(field => field.name === "summary")).toMatchObject({ description: "Shown in lists.", maxLength: 500 })
    expect(fields.find(field => field.name === "author")?.fields?.map(field => [field.name, field.required])).toEqual([["name", true], ["url", false]])
    expect(fields.find(field => field.name === "readingTime")?.minimum).toBe(1)
    expect(fields.find(field => field.name === "publishedOn")?.label).toBe("Published on")
    expect(fields.find(field => field.name === "days")?.item).toMatchObject({ kind: "date", label: "Item", required: true })
  })

  const site = {
    type: "object",
    properties: {
      logo: { type: "object", properties: { src: { type: "string" }, alt: { type: "string" } }, required: ["src", "alt"] },
      booking: { type: "object", properties: { label: { type: "string" }, to: { type: "string" }, icon: { type: "string" } }, required: ["label", "to"] },
      navigation: {
        type: "array",
        items: {
          type: "object",
          properties: { label: { type: "string" }, to: { type: "string" }, menu: { type: "string", enum: ["product", "company"] } },
          required: ["label", "to"],
        },
      },
      productMenu: {
        type: "object",
        properties: {
          items: { type: "array", items: { type: "object", properties: { label: { type: "string" }, to: { type: "string" } } } },
          featured: { type: "boolean" },
        },
      },
      rows: { type: "array", items: { type: "array", items: { type: "string" } } },
      menus: { type: "array", uniqueItems: true, items: { type: "string", enum: ["product", "company"] } },
      video: { type: "object", properties: { src: { type: "string" } } },
    },
  }

  it("edits arrays of shaped items as lists and objects with src and alt as images", () => {
    const fields = Object.fromEntries(describeConsoleSchemaFields(site).map(field => [field.name, field]))
    expect(fields.logo).toMatchObject({ kind: "object", image: { alt: "alt", src: "src" } })
    expect(fields.video?.image).toBeUndefined()
    expect(fields.navigation).toMatchObject({ kind: "list", item: { kind: "object", label: "Item" } })
    expect(fields.navigation?.item?.fields?.map(field => [field.name, field.kind, field.required])).toEqual([
      ["label", "string", true],
      ["to", "string", true],
      ["menu", "enum", false],
    ])
    expect(fields.productMenu?.fields?.[0]).toMatchObject({ kind: "list", item: { kind: "object" } })
    expect(fields.rows).toMatchObject({ kind: "list", item: { kind: "string-list" } })
    expect(fields.menus).toMatchObject({ kind: "enum-list", enum: ["product", "company"] })
    expect(fields.menus?.item).toBeUndefined()
  })

  it("starts new list items from their schema", () => {
    const fields = Object.fromEntries(describeConsoleSchemaFields(site).map(field => [field.name, field]))
    expect(consoleSchemaItemValue(fields.navigation!.item!)).toEqual({})
    expect(consoleSchemaItemValue(fields.rows!.item!)).toEqual([])
    expect(consoleSchemaItemValue(fields.menus!)).toEqual([])
  })

  it("titles list items by their label, name, or title field", () => {
    const item = describeConsoleSchemaFields(site).find(field => field.name === "navigation")!.item!
    expect(consoleItemTitle(item, { to: "/product", label: "Product", menu: "product" })).toEqual({ detail: "/product", title: "Product" })
    expect(consoleItemTitle(item, { to: "/about" })).toEqual({ title: "/about" })
    expect(consoleItemTitle(item, {})).toEqual({ title: "" })
    const group = describeConsoleSchemaFields({ type: "object", properties: { footer: { type: "array", items: { type: "object", properties: { title: { type: "string" }, links: site.properties.navigation } } } } })[0]!.item!
    expect(consoleItemTitle(group, { title: "Company", links: [{ label: "About", to: "/about" }] })).toEqual({ detail: "Links 1", title: "Company" })
    const enumItem = describeConsoleSchemaFields(site).find(field => field.name === "navigation")!.item!.fields!.find(field => field.name === "menu")!
    expect(consoleItemTitle(enumItem, "company")).toEqual({ title: "company" })
  })

  it("names each filled field of a folded object", () => {
    const fields = Object.fromEntries(describeConsoleSchemaFields(site).map(field => [field.name, field]))
    expect(consoleValueParts(fields.booking!, { label: "Book a demo", to: "https://cal.com/demo" })).toEqual([
      { label: "Label", text: "Book a demo" },
      { label: "To", text: "https://cal.com/demo" },
    ])
    expect(consoleValueParts(fields.productMenu!, { items: [{ label: "A" }, { label: "B" }], featured: true })).toEqual([
      { label: "Items", text: "2 items" },
      { label: "Featured", text: "" },
    ])
    expect(consoleValueParts(fields.productMenu!, { items: [], featured: false })).toEqual([])
  })

  it("starts a new document from schema defaults", () => {
    expect(consoleSchemaDefaults(posts)).toEqual({ category: "guide", featured: false, tags: [] })
  })

  it("drops empty optional values before a save", () => {
    const fields = describeConsoleSchemaFields(posts)
    expect(compactConsoleFieldValues(fields, { title: "", summary: "", readingTime: undefined, author: { name: "", url: "" }, tags: [] })).toEqual({ title: "", tags: [] })
    expect(compactConsoleFieldValues(fields, { title: "A", author: { name: "", url: "https://a.dev" } })).toEqual({ title: "A", author: { name: "", url: "https://a.dev" } })
    const navigation = describeConsoleSchemaFields({
      type: "object",
      properties: { navigation: { type: "array", items: { type: "object", properties: { label: { type: "string" }, menu: { type: "string" } }, required: ["label"] } } },
    })
    expect(compactConsoleFieldValues(navigation, { navigation: [{ label: "Product", menu: "" }, { label: "" }] })).toEqual({ navigation: [{ label: "Product" }, { label: "" }] })
  })

  it("derives document ids from titles", () => {
    expect(consoleDocumentSlug("Hello, Wörld! 2026")).toBe("hello-world-2026")
    expect(consoleDocumentSlug("  Launch / Notes  ")).toBe("launch/notes")
    expect(isConsoleDocumentId("2026/launch")).toBe(true)
    for (const id of ["", "/a", "a/", "a//b", "../a", "a\\b"]) expect(isConsoleDocumentId(id), id).toBe(false)
    expect(consoleFieldLabel("readingTime")).toBe("Reading time")
  })

  it("gives url and email fields their own input type", () => {
    const fields = describeConsoleSchemaFields({
      type: "object",
      properties: {
        website: { type: "string", format: "uri", maxLength: 2048 },
        link: { type: ["string", "null"], format: "url", maxLength: 2048 },
        email: { type: "string", format: "email", maxLength: 254 },
        title: { type: "string" },
        description: { type: "string", maxLength: 201 },
      },
    })
    expect(fields.map(field => field.kind)).toEqual(["string", "string", "string", "string", "text"])
    expect(fields.filter(field => field.kind === "string").map(consoleTextInputAttributes)).toEqual([
      { autocomplete: "url", inputmode: "url", type: "url" },
      { autocomplete: "url", inputmode: "url", type: "url" },
      { autocomplete: "email", inputmode: "email", type: "email" },
      { type: "text" },
    ])
  })

  it("shows small enums of a field that always has a value as a segmented control", () => {
    const fields = Object.fromEntries(describeConsoleSchemaFields({
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "review", "live"] },
        category: { type: "string", enum: ["guide", "release"], default: "guide" },
        level: { type: "integer", enum: [1, 2, 3] },
        tone: { type: "string", enum: ["calm", "loud"] },
        size: { type: "string", enum: ["small", "medium", "large", "huge"] },
        region: { type: "string", enum: ["Northern Europe", "Southeast Asia", "Americas"] },
      },
      required: ["status", "level", "size", "region"],
    }).map(field => [field.name, field]))
    expect(Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, consoleEnumControl(field)]))).toEqual({
      status: "segmented",
      category: "segmented",
      level: "segmented",
      tone: "select",
      size: "select",
      region: "select",
    })
  })

  it("chooses many enum values as checkboxes or one menu, in schema order", () => {
    const many = Array.from({ length: 20 }, (_, index) => `topic-${index + 1}`)
    const fields = Object.fromEntries(describeConsoleSchemaFields({
      type: "object",
      properties: {
        channels: { type: "array", uniqueItems: true, items: { type: "string", enum: ["email", "sms", "push"] } },
        topics: { type: "array", items: { type: "string", enum: many }, uniqueItems: true },
        sizes: { type: "array", uniqueItems: true, items: { type: "integer", enum: [1, 2, 3, 4, 5] } },
      },
      required: ["channels"],
    }).map(field => [field.name, field]))
    expect(Object.values(fields).map(field => [field.kind, field.enum?.length, consoleEnumControl(field)])).toEqual([
      ["enum-list", 3, "checkboxes"],
      ["enum-list", 20, "select"],
      ["enum-list", 5, "checkboxes"],
    ])
    expect(consoleEnumListValue(fields.channels!, ["push", "email"])).toEqual(["email", "push"])
    expect(consoleEnumListValue(fields.topics!, ["topic-20", "old", "topic-2", "topic-11"])).toEqual(["topic-2", "topic-11", "topic-20"])
    expect(consoleEnumListValue(fields.sizes!, [5, 1])).toEqual([1, 5])
    expect(consoleEnumListValue(fields.channels!, undefined)).toEqual([])
    expect(consoleFieldValueIssue(fields.channels!, [])).toBe("Channels is required.")
    expect(consoleValueSummary(fields.channels, ["email", "push"])).toBe("email, push")
  })

  it("shows a color() field as a color control that checks hex values", () => {
    const [accent, background] = describeConsoleSchemaFields({
      type: "object",
      properties: {
        accent: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", "x-vitehub-color": true },
        background: { anyOf: [{ type: "string", pattern: "^#[0-9a-fA-F]{6}$", "x-vitehub-color": true }, { type: "null" }] },
      },
      required: ["accent"],
    })
    expect([accent?.kind, background?.kind]).toEqual(["color", "color"])
    expect(consoleHexColor("#1E90FF")).toBe("#1e90ff")
    expect(["1e90ff", "#fff", "blue", undefined].map(consoleHexColor)).toEqual([undefined, undefined, undefined, undefined])
    expect(consoleFieldValueIssue(accent!, "#1e90ff")).toBeUndefined()
    expect(consoleFieldValueIssue(accent!, "blue")).toBe("Accent must be a hex color with six digits after the #.")
    expect(consoleFieldValueIssue(accent!, "#11223380")).toBe("Accent must be a hex color with six digits after the #.")
    expect(consoleFieldValueIssue(accent!, "")).toBe("Accent is required.")
    expect(consoleFieldValueIssue(background!, "")).toBeUndefined()
    expect(consoleSchemaItemValue(accent!)).toBe("")
    expect(humanizeConsoleFieldIssues([accent!], [{ field: "accent", message: "Expected a hex color, such as #1e90ff.", path: [] }])[0]?.message)
      .toBe("Accent must be a hex color with six digits after the #.")
    expect(consoleFieldValueIssue(background!, "   ")).toBe("Background must be a hex color with six digits after the #.")
    expect(compactConsoleFieldValues([background!], { background: "" })).toEqual({})
    expect(compactConsoleFieldValues([background!], { background: "   " })).toEqual({ background: "   " })
  })

  it("keeps custom color validation messages with different constraints", () => {
    const message = "Expected a hex color with an alpha channel."
    expect(consoleFieldIssueMessage("Accent", message)).toBe(message)
  })

  it("shows a markdown() field as a full-width Markdown editor", () => {
    const [hours, notes] = describeConsoleSchemaFields({
      type: "object",
      properties: {
        hours: { type: "string", contentMediaType: "text/markdown", "x-vitehub-markdown": true },
        notes: { anyOf: [{ type: "string", contentMediaType: "text/markdown", "x-vitehub-markdown": true }, { type: "null" }] },
      },
      required: ["hours"],
    })
    expect([hours?.kind, notes?.kind]).toEqual(["markdown", "markdown"])
    expect(consoleFieldValueIssue(hours!, "**Open** daily\n")).toBeUndefined()
    expect(consoleFieldValueIssue(hours!, "")).toBe("Hours is required.")
    expect(consoleFieldValueIssue(notes!, "")).toBeUndefined()
    expect(consoleSchemaItemValue(hours!)).toBe("")
  })

  it("pairs short fields that follow each other and keeps strings and other fields full width", () => {
    const fields = describeConsoleSchemaFields({
      type: "object",
      properties: {
        date: { type: "string", format: "date" },
        category: { type: "string", enum: ["guide", "release"] },
        status: { type: "string", enum: ["draft", "live"], default: "draft" },
        summary: { type: "string", maxLength: 500 },
        price: { type: "number" },
        stock: { type: "integer" },
        featured: { type: "boolean" },
        accent: { type: "string", "x-vitehub-color": true },
        publishedAt: { type: "string", format: "date-time" },
        author: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        hours: { type: "string", "x-vitehub-markdown": true },
        sku: { type: "string" },
        title: { type: "string", maxLength: 60 },
      },
    })
    expect(fields.filter(field => field.short).map(field => field.name))
      .toEqual(["date", "category", "price", "stock", "featured", "accent", "publishedAt"])
    expect([...consolePairedFields(fields)]).toEqual(["date", "category", "price", "stock", "featured", "accent"])
    expect([...consolePairedFields(fields.filter(field => field.name !== "date"))]).toEqual(["price", "stock", "featured", "accent"])
  })

  it("describes document references, one and many, and pairs a single reference", () => {
    const fields = describeConsoleSchemaFields({
      type: "object",
      properties: {
        author: { type: "string", minLength: 1, "x-vitehub-document": { collection: "authors" } },
        date: { type: "string", format: "date" },
        related: { type: "array", items: { type: "string", minLength: 1, "x-vitehub-document": { collection: "posts" } } },
        editor: { anyOf: [{ type: "string", "x-vitehub-document": { collection: "authors" } }, { type: "null" }] },
      },
      required: ["author"],
    })
    expect(fields.map(({ collection, kind, name, short }) => ({ collection, kind, name, short }))).toEqual([
      { collection: "authors", kind: "reference", name: "author", short: true },
      { collection: undefined, kind: "date", name: "date", short: true },
      { collection: "posts", kind: "reference-list", name: "related", short: undefined },
      { collection: "authors", kind: "reference", name: "editor", short: true },
    ])
    expect([...consolePairedFields(fields)]).toEqual(["author", "date"])
    const [author, , related] = fields
    expect(consoleSchemaItemValue(author!)).toBe("")
    expect(consoleSchemaItemValue(related!)).toEqual([])
    expect(consoleFieldValueIssue(author!, "")).toBe("Author is required.")
    expect(consoleFieldValueIssue(author!, "ada")).toBeUndefined()
    expect(consoleFieldValueIssue(related!, ["gone"])).toBeUndefined()
  })

  it("keeps acronyms in field labels", () => {
    expect(["seoTitle", "ogImage", "url", "id", "faq_items", "apiKey", "cta-label", "imageUrl", "video"].map(consoleFieldLabel))
      .toEqual(["SEO title", "OG image", "URL", "ID", "FAQ items", "API key", "CTA label", "Image URL", "Video"])
    const fields = describeConsoleSchemaFields({
      type: "object",
      properties: {
        seo: { type: "object", properties: { ogImage: { type: "string" }, url: { type: "string", format: "uri" } }, required: ["ogImage"] },
        canonicalUrl: { type: "string", title: "Canonical address" },
      },
    })
    expect(fields.map(field => field.label)).toEqual(["SEO", "Canonical address"])
    expect(consoleFieldValueIssue(fields[0]!.fields![1]!, "nope")).toBe("URL must be a valid URL.")
    expect(humanizeConsoleFieldIssues(fields, [{ field: "seo", message: "Required", path: ["ogImage"] }]).map(issue => issue.message))
      .toEqual(["SEO OG image is required."])
  })

  it("reads per-field issues from a CONTENT_INVALID failure", () => {
    const error = new ConsoleRequestError(422, "Some fields are invalid.", {
      code: "CONTENT_INVALID",
      details: { issues: [{ field: "title", message: "Required", path: [] }, { field: "tags", message: "Expected string", path: [1] }, { field: "navigation", message: "Required", path: [0, "label"] }, { field: "author", message: "Required", path: ["name"] }, { bad: true }] },
    })
    const issues = consoleFieldIssues(error)
    expect(issues).toHaveLength(4)
    expect(groupConsoleFieldIssues(issues!)).toEqual({ "author.name": ["Required"], "navigation.0.label": ["Required"], "tags.1": ["Expected string"], title: ["Required"] })
    expect(consoleFieldIssues(new ConsoleRequestError(409, "Conflict", { code: "WORKSPACE_CONFLICT" }))).toBeUndefined()
  })

  it("reads the documents a publish failure names", () => {
    const moved = new ConsoleRequestError(409, "Changed", {
      code: "WORKSPACE_CONFLICT",
      details: { documents: [{ id: "hello", expected: "a", actual: "b" }, { id: "gone", expected: "c", actual: null }, { expected: "x" }] },
    })
    expect(consolePublishMismatches(moved)).toEqual([{ id: "hello", expected: "a", actual: "b" }, { id: "gone", expected: "c", actual: null }])
    expect(consolePublishMismatches(new ConsoleRequestError(409, "Changed", { code: "WORKSPACE_CONFLICT", details: { actual: "b" } }))).toBeUndefined()
    const invalid = new ConsoleRequestError(422, "hello has invalid fields.", { code: "CONTENT_INVALID", details: { id: "hello", issues: [] } })
    expect(consoleInvalidDocument(invalid)).toBe("hello")
    expect(consoleInvalidDocument(new ConsoleRequestError(422, "Invalid", { code: "CONTENT_INVALID", details: { issues: [] } }))).toBeUndefined()
  })

  it("writes field issues as the field name and the constraint", () => {
    expect(consoleFieldIssueMessage("Name", "Invalid input: expected string, received undefined")).toBe("Name is required.")
    expect(consoleFieldIssueMessage("Title", "Too small: expected string to have >=1 characters")).toBe("Title must be at least 1 characters.")
    expect(consoleFieldIssueMessage("Summary", "Too big: expected string to have <=280 characters")).toBe("Summary must be at most 280 characters.")
    expect(consoleFieldIssueMessage("Reading time", "Too small: expected number to be >=1")).toBe("Reading time must be at least 1.")
    expect(consoleFieldIssueMessage("Url", "Invalid URL")).toBe("Url must be a valid URL.")
    expect(consoleFieldIssueMessage("Category", "Invalid option: expected one of \"guide\"|\"release\"")).toBe("Category must be one of the listed options.")
    expect(consoleFieldIssueMessage("Featured", "Invalid input: expected boolean, received string")).toBe("Featured must be on or off.")
    expect(consoleFieldIssueMessage("Title", "Add a title.")).toBe("Add a title.")
    expect(consoleFieldIssueMessage("Summary", "Keep the summary under 280 characters.")).toBe("Keep the summary under 280 characters.")

    const fields = describeConsoleSchemaFields(posts)
    expect(humanizeConsoleFieldIssues(fields, [
      { field: "author", message: "Invalid input: expected string, received undefined", path: ["name"] },
      { field: "title", message: "Required", path: [] },
      { field: "unknown", message: "Odd", path: [] },
    ]).map(issue => issue.message)).toEqual(["Author name is required.", "Title is required.", "Odd"])
  })

  it("checks a value on blur against the schema constraints", () => {
    const fields = Object.fromEntries(describeConsoleSchemaFields({ ...posts, required: ["title"] }).map(field => [field.name, field]))
    expect(consoleFieldValueIssue(fields.title!, "  ")).toBe("Title is required.")
    expect(consoleFieldValueIssue(fields.title!, "Hello")).toBeUndefined()
    expect(consoleFieldValueIssue(fields.summary!, "x".repeat(501))).toBe("Summary must be at most 500 characters.")
    expect(consoleFieldValueIssue(fields.readingTime!, 0)).toBe("Reading time must be at least 1.")
    expect(consoleFieldValueIssue(fields.readingTime!, 1.5)).toBe("Reading time must be a whole number.")
    expect(consoleFieldValueIssue(fields.summary!, "")).toBeUndefined()
    expect(consoleFieldValueIssue(fields.author!, {})).toBeUndefined()
    const url = fields.author!.fields!.find(field => field.name === "url")!
    expect(consoleFieldValueIssue(url, "vitehub dev")).toBe("URL must be a valid URL.")
    expect(consoleFieldValueIssue(url, "https://vitehub.dev")).toBeUndefined()
  })

  it("keeps the list view in the URL without defaults", () => {
    const options = { facets: ["category", "tags"], sorts: ["date:desc", "date:asc", "id:asc"] }
    const view = parseConsoleListQuery({ q: "launch", state: "draft", sort: "id:asc", "filter.category": "story", "filter.nope": "x" }, options)
    expect(view).toEqual({ filters: { category: "story" }, search: "launch", sort: "id:asc", state: "draft" })
    expect(consoleListQuery(view, "date:desc")).toEqual({ "filter.category": "story", q: "launch", sort: "id:asc", state: "draft" })
    const fallback = parseConsoleListQuery({ state: "archived", sort: "title:asc" }, options)
    expect(fallback).toEqual({ filters: {}, search: "", sort: "date:desc", state: "all" })
    expect(consoleListQuery(fallback, "date:desc")).toEqual({})
    rememberConsoleListQuery("posts", { state: "draft" })
    expect(consoleListQueryFor("posts")).toEqual({ state: "draft" })
    expect(consoleListQueryFor("pages")).toEqual({})
  })

  it("groups revisions by day and names collections in the singular", () => {
    const now = Date.parse("2026-10-14T12:00:00.000Z")
    const revision = (id: string, createdAt: string) => ({ action: "save", createdAt, id, ref: "draft" })
    const groups = groupConsoleRevisions([
      revision("a", "2026-10-14T11:00:00.000Z"),
      revision("b", "2026-10-14T01:00:00.000Z"),
      revision("c", "2026-10-13T09:00:00.000Z"),
      revision("d", "2026-10-02T09:00:00.000Z"),
      revision("e", "2025-12-30T09:00:00.000Z"),
    ], now, "UTC")
    expect(groups.map(group => [group.label, group.revisions.map(entry => entry.id).join("")])).toEqual([
      ["Today", "ab"],
      ["Yesterday", "c"],
      ["Oct 2", "d"],
      ["Dec 30, 2025", "e"],
    ])
    expect(consoleSingularLabel({ label: "Posts" })).toBe("Post")
    expect(consoleSingularLabel({ label: "Pages" })).toBe("Page")
    expect(consoleSingularLabel({ label: "Stories" })).toBe("Story")
    expect(consoleSingularLabel({ label: "News" })).toBe("Document")
    expect(consoleSingularLabel({ label: "Glass" })).toBe("Document")
    expect(consoleSingularLabel({ label: "Release notes" })).toBe("Document")
    expect(consoleSingularLabel({ label: "People" })).toBe("Document")
    expect(consoleSingularLabel({ label: "People", singularLabel: "Person" })).toBe("Person")
  })

  it("summarises nested objects in one line, never as JSON", () => {
    const place = describeConsoleSchemaFields({
      type: "object",
      properties: {
        location: {
          type: "object",
          properties: {
            city: { type: "string" },
            country: { type: "string" },
            position: { type: "object", properties: { lat: { type: "number" }, lng: { type: "number" } } },
            capital: { type: "boolean" },
            photo: { type: "object", properties: { pathname: { type: "string" } }, "x-vitehub-blob": { kind: "image", store: "default" } },
          },
        },
      },
    })[0]!
    expect(consoleValueSummary(place, { city: "London", country: "GB", position: { lat: 51.5, lng: -0.12 } })).toBe("London · GB · 51.5, -0.12")
    expect(consoleValueSummary(place, { city: "London", capital: true, photo: { pathname: "places/london.jpg" } })).toBe("London · Capital · london.jpg")
    expect(consoleValueSummary(place, { city: "Bath", capital: false, position: {} })).toBe("Bath")
    expect(consoleValueSummary(undefined, { tags: ["a", "b"], nested: { deep: { value: 1 } } })).toBe("a, b · 1")
    expect(consoleValueSummary(place, undefined)).toBe("")
    expect(consoleValueSummary(place, {})).toBe("")
  })

  it("collapses consecutive autosaves by one author into one History run", () => {
    const save = (id: string, createdAt: string, author = "Ada", action = "save") => ({ action, author, createdAt, id, ref: "draft" })
    const runs = groupConsoleRevisionRuns([
      save("a", "2026-10-14T11:10:00.000Z"),
      save("b", "2026-10-14T11:09:00.000Z"),
      save("c", "2026-10-14T11:00:00.000Z"),
      save("d", "2026-10-14T10:58:00.000Z", "Wes"),
      save("e", "2026-10-14T10:57:00.000Z", "Ada", "publish"),
      save("f", "2026-10-14T10:56:00.000Z"),
      save("g", "2026-10-14T10:30:00.000Z"),
    ])
    expect(runs.map(run => run.revisions.map(entry => entry.id).join(""))).toEqual(["abc", "d", "e", "f", "g"])
  })
})

describe.each(Object.getOwnPropertyNames(Object.prototype))("Console field named %s", (name) => {
  it("groups issues and reads only own keys", () => {
    expect(groupConsoleFieldIssues([{ field: name, message: "Required", path: [] }, { field: name, message: "Too short", path: [] }])).toEqual({ [name]: ["Required", "Too short"] })
    expect(consoleOwn({}, name)).toBeUndefined()
    expect(consoleOwn({ [name]: 1 }, name)).toBe(1)
  })
})

it("keeps ordinary field names grouped across calls", () => {
  const issues = [{ field: "title", message: "Required", path: [] }]
  expect(groupConsoleFieldIssues(issues)).toEqual({ title: ["Required"] })
  expect(groupConsoleFieldIssues([])).toEqual({})
})
