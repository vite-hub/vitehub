---
title: Browser limits and errors
description: Browser action timeouts, live handoff limits, driver capabilities, the network policy, and checks before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

- Browser Definitions run on Cloudflare, Node, and Vercel, and in dev. Netlify and Deno can use remote CDP, but it is not tested on those hosts.
- Off Cloudflare, `json()` returns `BROWSER_OPERATION_UNSUPPORTED`, because it needs the model of Browser Run. The other actions accept only the portable options.
- A Browser action waits 30 seconds by default. Timeout fields in the action input raise this to at most 6 minutes plus 30 seconds of grace.
- `npx vitehub inspect capabilities browser` prints what each driver can do, and the reason for each `false`. An action that the driver lacks returns `BROWSER_OPERATION_UNSUPPORTED` in its `[error, data]` tuple. `browser.open()` returns the same code for an `idleTimeout` or a `require` entry that the driver cannot give.
- On Browser Run, a session without `require`, `idleTimeout`, or a viewport larger than 2560 × 1440 pixels uses Kitesurf. Kitesurf cannot run some pages, such as pages with heavy scripts. It stops the page, and each later page step fails with `BROWSER_PAGE_CRASHED`. Open these pages with `browser.open({ require: ['fullChromium'] })`.
- Handoff refs expire after 60 seconds by default. Change it with `policy.handoffTtl` on `createBrowser()` or `ttl` on `session.handoff()`, as a duration string such as `'30s'`.

## Errors

See [Browser diagnostics](/docs/browser/diagnostics) for driver errors and fixes.

## Network policy

When a user gives the URL, set `network: 'public'` on the Definition. Each page that `browser.open()` opens then loads only `http:` and `https:` URLs on the public internet:

```ts [server/browsers/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  network: 'public',
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    return { url: await session.page.url(), image: await session.page.screenshot() }
  },
})
```

The policy blocks the page URL, each redirect, and requests from the page and its frames when the host is a local name such as `localhost`, or a loopback, private, CGNAT, link-local, multicast, or other non-public address. It uses the same list as [`publicFetch()`](/docs/runtime/public-fetch). On Node, it also blocks requests when DNS verification fails. `page.goto()` throws `BROWSER_NETWORK_BLOCKED` when it blocks the page or a redirect. A blocked image, script, or frame fails in the page, as an ad blocker does.

If the browser cannot intercept a child target, such as a dedicated worker in Chromium, ViteHub does not resume it. Pending and later page steps fail with `BROWSER_NETWORK_UNSUPPORTED` instead.

| Driver | What the policy checks |
| --- | --- |
| Local Chromium | The URL of each request. On Node, also each address that DNS returns for the host, before the request continues. |
| Remote CDP | The same checks, made by your server. The remote browser resolves names on its own network, so a name that is public for your server can still be private for the browser. Limit the network of the browser service too. |
| Cloudflare Browser Run | The URL of each request. Workers cannot read DNS answers, so a public name that resolves to a private address is not blocked by ViteHub. The session uses Chromium, because Kitesurf cannot intercept requests. |

The policy does not cover:

- DNS rebinding. Chromium resolves the name again after the check, so a name whose answer changes between the check and the connection can reach a private address. On Node, limit the network of the browser process if this matters.
- WebSocket connections, service workers, and new windows that the page opens.
- `browser.content()`. With `network: 'public'`, it returns `BROWSER_OPERATION_UNSUPPORTED`. Use `browser.open()` and `page.goto()`.
- `useBrowser()` actions. They have no network policy.

A CDP client that connects to Kitesurf throws `BROWSER_NETWORK_UNSUPPORTED` instead of opening an unguarded page.

## Production checks

Run browser automation only from trusted server code. A session can see logged-in pages, cookies, screenshots, network responses, and private UI.

> [!WARNING]
> When a request gives the URL, checking only the first URL is not enough. Set [`network: 'public'`](#network-policy), which checks every request, including redirects and subresources, and limit network access at the provider for what it does not cover. Treat the page as untrusted input.

Do not log provider session ids, CDP endpoints, cookies, authorization headers, or raw handoff refs. Screenshots and downloads are user data: apply your artifact storage, retention, and approval rules.

On Cloudflare, inspect the generated `wrangler.json` before you deploy. On Node, check that the server image has Chromium. On Vercel, check that `BROWSER_CDP_URL` is set. Then test the deployed app. A good build proves imports and generated output, not that the provider works. Run `vitehub inspect definitions` to list Browser Definitions.
