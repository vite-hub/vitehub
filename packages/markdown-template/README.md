# @vite-hub/markdown-template

[![npm version](https://img.shields.io/npm/v/@vite-hub/markdown-template)](https://npmx.dev/package/@vite-hub/markdown-template)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/markdown-template)](https://npmx.dev/package/@vite-hub/markdown-template)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/markdown-template` turns a Markdown template string and explicit data into Markdown. It supports escaped scalar values, trusted Markdown fragments, and bounded conditions. The direct renderer does not evaluate JavaScript or read files and URLs on its own.

Use `renderMarkdownFile()` for a local Markdown path. Use `renderMarkdownTemplate()` when your application already has the template string.

User docs: [Markdown templates](https://vitehub.dev/docs/markdown-template).

## Install

```sh
pnpm add @vite-hub/markdown-template
```

The package requires Node.js 24.15 or newer.

## Render a template string

Pass the complete data object with the template. Double braces insert a scalar as escaped Markdown text. Use the `Insert` component for trusted Markdown fragments.

```ts
import { renderMarkdownTemplate } from "@vite-hub/markdown-template"

const markdown = await renderMarkdownTemplate([
  "# Review {{ data.number }}",
  "",
  "Title: {{ data.title }}",
  "",
  ":insert{:markdown=\"data.files\"}",
].join("\n"), {
  data: {
    files: "## Files\n\n- `README.md`",
    number: 42,
    title: "*Draft*",
  },
})

console.log(markdown)
```

The call returns this exact string:

```md
# Review 42

Title: \*Draft\*

## Files

- `README.md`
```

`title` cannot create emphasis because `{{ data.title }}` escapes its Markdown syntax. `files` keeps its heading and list because the `Insert` component parses the trusted value as Markdown.

## User reference

- [Template syntax](https://vitehub.dev/docs/markdown-template/syntax) for scalar bindings (`{{ data.path }}`), link/XML attributes, `::if` / `::else-if` / `::else` (`MARKDOWN_TEMPLATE_R0024`), `::each`, `:insert`, and literal `@./policy.md` references.
- [Markdown template API](https://vitehub.dev/docs/markdown-template/server-api) for `.template.md` imports, `?markdown-template`, and `renderMarkdownTemplate()` options.

## Contributor contracts

- **Dotted-key lookup**: Dotted keys resolve by the longest matching own key before nested traversal. For `{ "support.customer": "Acme", "support.customer.name": "Primary" }`, both `data.support.customer` and `data.support.customer.name` remain addressable regardless of key insertion order. If a longer object prefix has no matching descendant, lookup continues through shorter prefixes without merging or mutating the objects. Exact dotted keys take precedence over nested values, including array length.
- **Link destinations and XML attributes**: The renderer HTML-escapes scalar bindings inside quoted XML-style attributes. A binding inside only part of a destination does not create a link (for example, `[Open review](/reviews/{{ data.id }})` renders as literal, non-clickable text). In addition to `javascript:`, `data:`, control characters, and malformed percent escapes, the renderer rejects path backslashes in schemeless destinations and in `file:`, `ftp:`, `http:`, `https:`, `ws:`, and `wss:` URLs.
- **File rendering and imports**: `renderMarkdownFile()` renders local Markdown files explicitly; references such as `@./policy.md` and `@workspace.policy` stay literal text.
- **Vite module resolution**: `@vite-hub/markdown-template/vite` exports `hubMarkdownTemplate()`, which `vitehub()` adds when this package is installed. Adding it manually to `plugins` triggers Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). The plugin compiles plain template file paths into renderer modules while preserving virtual IDs and resolver queries or fragments; the exact `?markdown-template` suffix selects this package's file renderer.
