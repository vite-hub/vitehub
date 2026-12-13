---
title: Docs site limits and errors
description: What @vite-hub/docs does not do yet, and the cause and fix of each error that it shows.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

- **Nuxt only.** `@vite-hub/docs` requires Nuxt and does not run in plain Vite apps.
- **One design.** Customize visuals via `app.config.ts`, CSS variables, or component overrides rather than themes. See [Design](/docs/docs-site/configure#design).
- **Only local folders watch for changes.** Dev watches `dir` and folder `sources`; restart the server to refresh remote sources such as `github()`. Sections map to folders under `base`, and each page belongs to one section.
- **Build-time pages.** Production builds bake the manifest, agent resources, and routes from build-time files. In dev, body edits show on reload; adding pages or changing titles/order restarts the server.
- **No default `/docs` page.** Without `content/docs/index.md`, `/docs` returns 404 and nav links open the first section.
- **Browser search.** Production pages load the search index on idle (or on dialog open with Save-Data enabled). Each `h2` and `h3` is one entry, ranked by title, headings, then text.
- **Comments require `vite-hub/nuxt`.** Threads store in a ViteHub Database. See [Comments](/docs/docs-site/configure#comments).
- **Docs assistant.** Runs Codex on Node.js and a model-backed Driver on Cloudflare Workers, both using the ChatGPT plan. See [assistant limits](/docs/docs-site/assistant#limits).

## Errors

A build error of the docs module has a code, such as `DOCS_CONTENT_INVALID`, `DOCS_REDIRECTS_BROKEN`, or `DOCS_SEO_FAILED`. The error names the cause and the fix, and its `docs` link opens the page of its code.

### Assistant errors in the panel

The assistant panel shows its Agent and Connection errors, such as `AGENT_R1016` when the ChatGPT grant is missing. See [ChatGPT plan recovery](/docs/connections/chatgpt#recovery), [Connections limits and errors](/docs/connections/limits-and-errors), and [Errors and diagnostics](/docs/reference/errors-diagnostics).
