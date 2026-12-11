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

The policy blocks a local name such as `localhost`, and a loopback, private, CGNAT, link-local, multicast, or other non-public address. It uses the same list as [`publicFetch()`](/docs/reference/public-fetch). `page.goto()` throws `BROWSER_NETWORK_BLOCKED` when it blocks the page or a redirect. A blocked image, script, frame, or WebSocket fails in the page, as an ad blocker does.

What the driver can check is different. `capabilities.publicNetwork` tells you: `connections` checks each connection that the browser opens, and `requests` checks the URL of each request.

`network: 'public'` requires `connections`. It is the same as `{ access: 'public', enforce: 'connections' }`. On a driver without `connections`, such as Cloudflare Browser Run or a remote CDP browser that is not a ViteHub Browser sidecar, `browser.open()` returns `BROWSER_OPERATION_UNSUPPORTED` and does not open a page. A build for Cloudflare, Vercel, Deno, or Netlify fails with `BROWSER_NETWORK_ENFORCE_UNAVAILABLE`, because their driver checks request URLs at most.

To accept checks of request URLs only, write it in the Definition:

```ts [server/browsers/scan.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  network: { access: 'public', enforce: 'requests' },
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    return { url: await session.page.url() }
  },
})
```

Do this only when the browser has no route to your private network, as on Cloudflare Browser Run or a browser service outside your network. `enforce: 'requests'` still uses `connections` on a driver that has it. The managed session reports the check it uses in `inspect().networkEnforcement`.

`createBrowser().open({ network: 'public' })` requires `connections`. Request checks are only available on a page that a Browser Definition opens.

| Driver | `publicNetwork` | What the policy checks | What it does not check |
| --- | --- | --- | --- |
| Local Chromium (Node, Docker, dev) | `connections` | Every connection of the browser. ViteHub starts Chromium behind an egress proxy on `127.0.0.1`. For each HTTP request, HTTPS tunnel, and WebSocket, the proxy resolves the host, checks each address, and connects to the checked address. Chromium resolves no names itself, and WebRTC over UDP and QUIC are off. This covers DNS rebinding, redirects, frames, workers, service workers, and new windows. | Nothing that Chromium sends. A `localBrowser({ args })` switch that changes the proxy, such as `--proxy-server`, fails with `BROWSER_NETWORK_UNSUPPORTED`. |
| ViteHub Browser sidecar (`egress: 'vitehub-sidecar'`) | `connections` | Every connection of the sidecar Chromium, through the same egress proxy as local Chromium. ViteHub asks the sidecar to confirm the proxy before each session with `network: 'public'`. See [Run Chromium in a sidecar container](/docs/browser/hosts#run-chromium-in-a-sidecar-container). | CDP commands. A CDP client can open a Browser Context with its own proxy, so only the app may connect: set a token. A blocked connection is a network error in the page, not `BROWSER_NETWORK_BLOCKED`. |
| Remote CDP (Vercel, another Docker container, a browser service) | `requests` | With `enforce: 'requests'`, the URL of each request of the page, its frames, its workers, and the windows that it opens. A new window starts only after ViteHub intercepts its requests. A service worker never starts, so it cannot control a page or send a request. Your server also resolves the host and blocks it when an address is private or DNS fails. ViteHub did not start the browser and cannot see its network. | DNS rebinding and WebSockets. CDP cannot pause a WebSocket handshake, so ViteHub does not check its URL. The browser resolves names on its own network, so a name that is public for your server can be private for the browser. A Chromium container on your network can reach it, so do not set `enforce: 'requests'` there. Use the ViteHub Browser sidecar. |
| Cloudflare Browser Run | `requests` | With `enforce: 'requests'`, the URL of each request of the page, its frames, its workers, and the windows that it opens. A service worker never starts, so it cannot control a page or send a request. The session uses Chromium, because Kitesurf cannot intercept requests. | DNS answers, because Workers cannot read them, so a public name that resolves to a private address is not blocked by ViteHub. Also DNS rebinding and WebSockets, because CDP cannot pause a WebSocket handshake. The browser runs on the network of Cloudflare, not on yours, so it cannot reach the private network of your servers. Cloudflare does not document that Browser Run blocks private addresses on its own network. |

On every driver, the policy does not cover:

- `browser.content()`. With `network: 'public'`, it returns `BROWSER_OPERATION_UNSUPPORTED`. Use `browser.open()` and `page.goto()`.
- `useBrowser()` actions. They have no network policy.

If the browser cannot intercept a child target, such as a dedicated worker in Chromium, ViteHub does not resume it. Pending and later page steps fail with `BROWSER_NETWORK_UNSUPPORTED` instead. A CDP client that connects to Kitesurf throws `BROWSER_NETWORK_UNSUPPORTED` instead of opening an unguarded page.

## Production checks

Run browser automation only from trusted server code. A session can see logged-in pages, cookies, screenshots, network responses, and private UI.

> [!WARNING]
> When a request gives the URL, checking only the first URL is not enough. Set [`network: 'public'`](#network-policy). On local Chromium it checks every connection. On drivers that support request checks only, limit network access at the provider for what the checks do not cover. Treat the page as untrusted input.

Do not log provider session ids, CDP endpoints, cookies, authorization headers, or raw handoff refs. Screenshots and downloads are user data: apply your artifact storage, retention, and approval rules.

On Cloudflare, inspect the generated `wrangler.json` before you deploy. On Node, check that the server image has Chromium. On Vercel, check that `BROWSER_CDP_URL` is set. Then test the deployed app. A good build proves imports and generated output, not that the provider works. Run `vitehub inspect definitions` to list Browser Definitions.
