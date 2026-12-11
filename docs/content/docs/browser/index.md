---
title: Browser
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Load and control web pages from server code. ViteHub picks Browser Run or Chromium for each host.
navigation.order: 1
icon: i-lucide-monitor
---

::product-hero{install="vitehub add browser" headline="Open and control web pages from server code." tagline="Define tasks with `defineBrowser()` or call `useBrowser()` from `vite-hub/browser` on Browser Run or Chromium."}
  :landing-demo{name="browser"}
::

## Use it when

| You need | Use |
| --- | --- |
| Rendering JavaScript pages, screenshots, PDFs, or multi-step flows | Browser |
| Static HTML or JSON over HTTP | `fetch()` |
| Isolated shell commands or npm packages | [Sandbox](/docs/sandbox) |

## Hosts

::support-matrix{rows="browser"}
::

[Compare Browser hosts](/docs/browser/hosts).

## What you get

- [Multi-step sessions](/docs/browser/server-api#keep-a-page-session-open): define tasks in `server/browsers/` and drive pages with `browser.open()`.
- [One-shot actions](/docs/browser/server-api#browser-actions): call `useBrowser()` for HTML, Markdown, links, screenshots, and PDFs without a file.
- [Public network policy](/docs/browser/limits-and-errors#network-policy): set `network: 'public'` to block loopback and private addresses for user URLs.
- [Live handoff](/docs/browser/server-api#live-handoff): hand a live browser session to a user with short-lived refs.
- [Agent Capability](/docs/browser/agent-capability): let an Agent browse pages and capture screenshots with approval.

## Limits

- Default action timeout is 30 seconds (max 6 minutes plus 30 seconds grace). Handoff refs expire after 60 seconds.
- `json()` requires Cloudflare Browser Run. Viewports above 2560 by 1440 pixels or `require: ['fullChromium']` bypass Kitesurf.
- `network: 'public'` requires local Chromium or the ViteHub sidecar; Cloudflare and remote CDP enforce requests only.

See [Limits and errors](/docs/browser/limits-and-errors).

## Next

- [Run a browser task](/docs/browser/get-started)
- [Read the server API](/docs/browser/server-api)

::agent-only
Install with `vitehub add browser` (or `pnpm add @vite-hub/browser`). Import `defineBrowser` and `useBrowser` from `vite-hub/browser`. Browser Definitions in `server/browsers/` use Browser Run on Cloudflare, local Chromium on Node and dev, and `BROWSER_CDP_URL` on Vercel. Netlify and Deno are untested.

Use `browser.open()` for portable multi-step sessions and `useBrowser()` for one-shot actions (`content`, `markdown`, `links`, `screenshot`, `pdf`). Only `json()` requires Cloudflare Browser Run; other drivers return `BROWSER_OPERATION_UNSUPPORTED`.

Treat remote pages as untrusted input. Set `network: 'public'` on Definitions that open user URLs; on Cloudflare or remote CDP outside your network, use `network: { access: 'public', enforce: 'requests' }`. Never log CDP endpoints, cookies, or handoff refs. Prove one complete run with session cleanup and check `vitehub inspect capabilities browser`.
::
