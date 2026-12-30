---
title: Markdown template API
description: Install @vite-hub/markdown-template, import .template.md files, and call renderMarkdownTemplate() with options.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-file-code
---

Use `@vite-hub/markdown-template` directly from TypeScript or import `*.template.md` files through `vitehub()`.

## Install

Install `@vite-hub/markdown-template` (`pnpm add @vite-hub/markdown-template`) on Node.js 24.15 or newer.

## Import a template file

Put a `*.template.md` file next to the module that renders it. Importing the file returns an async render function.

```md [server/agents/reviewer/prompt.template.md]
# Review {{ data.pullRequest.number }}

Title: {{ data.pullRequest.title }}
```

```ts [server/agents/reviewer/agent.ts] fragment
import renderPrompt from './prompt.template.md'

const prompt = await renderPrompt({
  pullRequest: { number: 611, title: 'Refine navigation' },
})
```

- ViteHub only bundles `*.template.md` files you import directly. `@./partial.md` stays literal text and bundles nothing.
- Deployed apps never read `.template.md` source files from disk at runtime.
- The render function takes an optional `Record<string, unknown>` and returns `Promise<string>`.
- You can group templates in a folder like `./templates/`. ViteHub does not scan folders, so import each file you use. Several callers can import the same template from a shared path.

To pick a template at runtime, map the allowed names in TypeScript:

```ts [server/agents/reviewer/replies.ts] fragment
import renderFailure from './failure.template.md'
import renderSuccess from './success.template.md'

export const replies = {
  failure: renderFailure,
  success: renderSuccess,
} as const
```

Query imports must end with exactly `?markdown-template`. Compound queries and hash fragments are not supported. If another Vite plugin resolves a template import to a virtual ID, or to an ID with its own query or fragment, ViteHub leaves it to that plugin.

`vitehub()` sets up template imports automatically. It writes module types to `.vitehub/types`, so include it in `tsconfig.json`.

To reuse a shared section, render it in TypeScript first and pass the string as a Markdown fragment.

## Render a template string

Pass a template string and `{ data }` to `renderMarkdownTemplate()` from `vite-hub/markdown-template`. It returns `Promise<string>`, escaping `{{ data.* }}` bindings as literal text and rendering `:insert{:markdown="..."}` as Markdown; see [Get started](/docs/markdown-template/get-started#render-a-document) for a runnable example and [Template syntax](/docs/markdown-template/syntax) for `::if`, `::each`, and dynamic attributes.

## Rendering behavior

Comark parses, escapes, renders components, and formats the output. It may change whitespace, quote style, or component syntax, so the output is not byte-for-byte identical to your source. Bindings and components inside code spans and code blocks stay literal.

The renderer does no file or network I/O and has no public syntax-tree hooks. Compute compound conditions in TypeScript.

## Render options

`renderMarkdownTemplate(template, options?)` returns `Promise<string>`. Options:

- `data?: Record<string, unknown>`, default `{}`.
- `plugins?: ComarkPlugin[]` adds Comark syntax handlers.
