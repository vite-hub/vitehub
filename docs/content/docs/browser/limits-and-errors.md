---
title: Browser limits and errors
description: Browser action timeouts, live handoff limits, engine differences, and checks before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

- Browser Definitions run on Cloudflare, Node, and Vercel, and in dev. Netlify and Deno can use remote CDP, but it is not tested on those hosts.
- Off Cloudflare, the only quick action is `runBrowserContent()`. The others need Browser Run.
- A Browser action waits 30 seconds by default. Timeout fields in the action input raise this to at most 6 minutes plus 30 seconds of grace.
- The Kitesurf engine has no idle timeout and no live handoff.
- On Kitesurf, each viewport side must be from 16 to 2560 pixels, and the viewport can have at most 2560 × 1440 pixels. Use Chromium for a larger viewport.
- Kitesurf cannot run some pages, such as pages with heavy scripts. It stops the page, and each later page step fails with `BROWSER_PAGE_CRASHED`. Use Chromium for these pages.
- Handoff refs expire after 60 seconds by default. Change it with `policy.handoffTtl` on `createBrowser()` or `ttl` on `session.handoff()`.

## Errors

### BROWSER_UNAVAILABLE

The build does not turn on Browser, or a Browser Definition cannot use its Browser Run binding. `runBrowserAction()` returns this error in a `500` response for disabled builds, and `runBrowserContent()` returns `BROWSER_CONTENT_FAILED` with it in `error.cause`. `runBrowser()` and `browser.open()` in a Definition throw it. `error.details` has the `host`, the `reason`, and the `fix`. See [Builds without Browser](/docs/browser/hosts#builds-without-browser).

See [Browser diagnostics](/docs/browser/diagnostics) for driver errors and fixes.

## Production checks

Run browser automation only from trusted server code. A session can see logged-in pages, cookies, screenshots, network responses, and private UI.

> [!WARNING]
> When a request gives the URL, checking only the first URL is not enough. Check the protocol, host, and resolved address of every request, including redirects and subresources, or limit network access at the provider. Treat the page as untrusted input.

Do not log provider session ids, CDP endpoints, cookies, authorization headers, or raw handoff refs. Screenshots and downloads are user data: apply your artifact storage, retention, and approval rules.

On Cloudflare, inspect the generated `wrangler.json` before you deploy. On Node, check that the server image has Chromium. On Vercel, check that `BROWSER_CDP_URL` is set. Then test the deployed app. A good build proves imports and generated output, not that the provider works. Run `vitehub inspect definitions` to list Browser Definitions.
