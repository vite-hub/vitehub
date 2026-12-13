---
title: Markdown templates
description: Render predictable Markdown from explicit data, simple conditions, and reusable fragments.
navigation.title: Overview
navigation.order: 1
icon: i-vscode-icons-file-type-markdown
---

::agent-only
Use Markdown Templates when an application needs predictable Markdown composition with data bindings, conditions, or fragments. The renderer does not evaluate JavaScript or read files implicitly.

Start with the [Markdown Template tutorial](/docs/markdown-template/get-started). Keep input data explicit, validate it before rendering, and prove interpolation, a false condition, a fragment, and an invalid value.
::

`@vite-hub/markdown-template` fills Markdown templates with explicit data, conditions, loops, and trusted Markdown fragments. It never evaluates JavaScript or reads template files implicitly. Use `renderMarkdownFile()` to read and render an explicit local path or `file:` URL at runtime. Use Markdown templates for Agent Instructions, review prompts, email templates, and other generated documents that must keep your Markdown structure.

## Pages in this section

- [Get started](/docs/markdown-template/get-started): install the package, bind data, and render your first template.
- [Template syntax](/docs/markdown-template/syntax): `{{ data.* }}` bindings, dynamic attributes, `::if` conditions, `::each` loops, and `:insert` trusted Markdown fragments.
- [Server API](/docs/markdown-template/server-api): install `@vite-hub/markdown-template`, import `*.template.md` files, call `renderMarkdownTemplate()`, and configure render options.
- [Migrate](/docs/markdown-template/migrate): move existing templates from the old syntax to Comark syntax.
- [Diagnostics](/docs/markdown-template/diagnostics): error codes for invalid bindings, loops, and template syntax.

## Related pages

- [Agent Instructions](/docs/agents/instructions)
- [Import paths](/docs/reference/import-paths)
