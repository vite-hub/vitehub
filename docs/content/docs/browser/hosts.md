---
title: Browser hosts
description: "Browser Definitions pick a driver per host: Browser Run on Cloudflare, local Chromium on Node and in dev, and a remote Chromium on Vercel."
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

The same Browser Definition and the same `useBrowser()` calls run on every host. The conformance suite runs one set of tests on Cloudflare Browser Run (with a fake binding), local Chromium, and a remote Chromium over CDP: the page methods, screenshots, cookies, init scripts, timeouts, `close()`, `inspect()`, and each action. This page lists what still differs.

## Capabilities

`useBrowser().capabilities` and `createBrowser({ driver }).capabilities` return this table for the driver. A method whose flag is `false` returns `BROWSER_OPERATION_UNSUPPORTED`, and `browser.open({ require })` refuses a session that needs a flag that is `false`. A test checks the table against the capabilities of each driver, so the two cannot differ.

| Capability | Cloudflare | Local | CDP | CDP sidecar |
| --- | --- | --- | --- | --- |
| `actions` | accessibilityTree, content, json, links, markdown, pdf, scrape, screenshot, snapshot | accessibilityTree, content, links, markdown, pdf, scrape, screenshot, snapshot. `json` needs the model of Browser Run. | accessibilityTree, content, links, markdown, pdf, scrape, screenshot, snapshot. `json` needs the model of Browser Run. | accessibilityTree, content, links, markdown, pdf, scrape, screenshot, snapshot. `json` needs the model of Browser Run. |
| `extensions` | No. The browser runs outside the server and cannot read extension folders. | Yes. The headless shell cannot load them, so set `BROWSER_EXECUTABLE_PATH` to a full Chromium. | No. The browser runs outside the server and cannot read extension folders. | No. The browser runs outside the server and cannot read extension folders. |
| `fullChromium` | Yes. Browser Run uses Kitesurf by default, and Chromium for `require: ['fullChromium']`. | Yes | Yes | Yes |
| `idleTimeout` | Yes | No. A local Chromium runs until `session.close()`. | No. The remote browser service sets its own idle timeout. | No. The remote browser service sets its own idle timeout. |
| `liveHandoff` | Yes. Browser Run uses Chromium for `require: ['liveHandoff']`. | Yes | No. The session ends when it disconnects. | No. The session ends when it disconnects. |
| `maxViewport` | 10000 x 10000 CSS pixels. Kitesurf takes at most 2560 x 1440. | 10000 x 10000 CSS pixels | 10000 x 10000 CSS pixels | 10000 x 10000 CSS pixels |
| `publicNetwork` | requests on managed Definition pages. Browser Run runs on the network of Cloudflare, so ViteHub cannot check the address of a connection. A Definition needs `network: { access: 'public', enforce: 'requests' }`. | connections. Chromium sends each connection through the ViteHub egress proxy, which checks the address it connects to. | requests on managed Definition pages. ViteHub did not start the browser, so a Definition needs `network: { access: 'public', enforce: 'requests' }`. | connections. The Chromium of the sidecar sends each connection through the ViteHub egress proxy. Set `egress: 'vitehub-sidecar'`. |
| `scale` | Yes. Kitesurf supports only a scale of 1, so ViteHub asks for `require: ['scale']`. | Yes | Yes | Yes |

## Drivers

`browser: true` picks the driver from the host.

| Host | Driver | What to set |
| --- | --- | --- |
| Cloudflare | Browser Run | Nothing. ViteHub writes the Browser binding to `wrangler.json`. |
| Node and Docker | Local Chromium | Install Chromium on the server. ViteHub finds it, or reads `BROWSER_EXECUTABLE_PATH`. |
| Vercel | Remote Chromium over CDP | `BROWSER_CDP_URL`, such as a Browserless or Browserbase WebSocket URL. |
| Dev on Node | Local Chromium | The same as Node. Set `remote: true` to call Browser Run from Cloudflare dev. |
| Dev in Miniflare | Browser Run | Set `remote: true`, or switch Nitro to `node-worker` for local Chromium. |
| Netlify and Deno | Remote Chromium over CDP (not tested on these hosts) | `BROWSER_CDP_URL`. The build warns with `VITE_HUB_BROWSER_PROVIDER_FROM_ENV` if it is not set at build time. |

On every Node host, `BROWSER_CDP_URL` wins over the local Chromium. Use it to share one Chromium between servers.

Only local Chromium loads Chromium extensions. See [Load extensions](/docs/browser/server-api#load-extensions). An `extensions` property directly in a `defineBrowser({ ... })` call makes the build warn on Cloudflare, Vercel, Netlify, and Deno.

Local Chromium checks these paths in order:

1. `BROWSER_EXECUTABLE_PATH`.
2. The newest Chromium that `npx playwright install chromium` downloaded.
3. A system Chromium or Google Chrome, such as `/usr/bin/chromium`.

When it finds none, the call fails with `BROWSER_CHROMIUM_NOT_FOUND` and the fix. For a Docker image, install Chromium in the image:

```dockerfile [Dockerfile]
RUN apt-get update && apt-get install -y chromium
```

Chromium runs in its own sandbox. A root process, the default in Docker, runs without it, because Chromium refuses it. Ubuntu 23.10 and newer can block the sandbox for a downloaded Chromium, and the call fails with `BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE`. On a trusted host, set `BROWSER_SANDBOX=false`.

`BROWSER_CDP_URL` takes two forms. A `ws://` or `wss://` URL is the browser WebSocket, with its token if the service needs one. An `http://` or `https://` URL is a Chromium that runs with `--remote-debugging-port`. Chromium answers DevTools requests only when the host is an IP address or `localhost`. When it refuses a host name, such as `http://browser:9222` for a Chromium in another container, ViteHub resolves the name and connects to its IP address. Headless Chromium listens on `127.0.0.1` only, so that container still needs a TCP forward from its network port to the DevTools port, such as `socat`, or the ViteHub Browser sidecar. Both forms need support for creating a fresh Browser Context per session. ViteHub opens a page in that context and removes the context when the session closes. The URL can hold a token, so keep it in a secret.

If the Chromium wants a bearer token in a header, set `BROWSER_CDP_TOKEN`. ViteHub sends it as `Authorization: Bearer` on the `/json/version` request and on the WebSocket. For `cdpBrowser()`, pass the `token` option.

### Run Chromium in a sidecar container

A remote Chromium resolves names and connects on its own network, so ViteHub cannot check its connections. The Browser sidecar fixes this for a Chromium that you run next to the app, such as a second Docker container. It starts Chromium behind the ViteHub egress proxy, as local Chromium does with `network: 'public'`, and serves its DevTools endpoint on a network port. A Browser Definition with `network: 'public'` then works with the remote Chromium.

```ts [sidecar.mjs]
import { startBrowserSidecar } from 'vite-hub/browser/sidecar'

await startBrowserSidecar({ token: process.env.BROWSER_CDP_TOKEN })
```

Use a container with Node and Chromium. Install both `vite-hub` and `@vite-hub/browser` in it, then run the file. The sidecar listens on `0.0.0.0:9222` by default. Set `host` and `port` to change it. It takes the options of `localBrowser()`, such as `executablePath` and `sandbox`. In the app container, set:

```bash [.env]
BROWSER_CDP_URL=http://browser:9222
BROWSER_CDP_TOKEN=<the same token>
BROWSER_CDP_EGRESS=vitehub-sidecar
```

For a driver that you create, use `cdpBrowser({ url, token, egress: 'vitehub-sidecar' })`. Its `capabilities.publicNetwork` is `connections`. Before a session with `network: 'public'` opens, ViteHub asks `GET /vitehub/sidecar` for the egress proxy and the path of the browser WebSocket. ViteHub does not follow a redirect, and it connects only to the browser that the sidecar names. When the sidecar does not confirm it, the session fails with `BROWSER_SIDECAR_UNAVAILABLE`. Any other `BROWSER_CDP_EGRESS` value fails with `BROWSER_CDP_EGRESS_INVALID`.

Limits:

- A CDP client controls the browser, and it can open a Browser Context with its own proxy. The sidecar does not check CDP commands, so keep its port on the private network and set a token. A sidecar on an address that is not loopback fails to start without a token, with `BROWSER_SIDECAR_TOKEN_REQUIRED`.
- A blocked connection is a network error in the page. The sidecar logs it, but the app does not get `BROWSER_NETWORK_BLOCKED` for it. ViteHub still checks the page URL before `page.goto()`.
- All sessions share one Chromium. Each session has its own Browser Context.

Off Cloudflare, `useBrowser()` runs every action in `capabilities.actions` in a page session. `json()` asks a model for the data, so it needs Browser Run and returns `BROWSER_OPERATION_UNSUPPORTED` on the other drivers. An action accepts the portable options `timeout`, `viewport`, `userAgent`, `waitForSelector`, `screenshotOptions`, and `elements`. Other Browser Run options fail with `BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN`. See [Browser actions](/docs/browser/server-api#browser-actions).

## Cloudflare

The Cloudflare host writes the Browser Run binding, a default `compatibility_date`, and the `nodejs_compat` flag to the generated `wrangler.json`. `vitehub()` keeps your other Wrangler fields.

If `vite dev` runs Nitro on Node, Browser Definitions can use local Chromium. If Nitro runs in Miniflare, set `browser: { remote: true }` to use Browser Run, or set Nitro's `devServer.runner` to `node-worker` to use local Chromium. Browser Run needs a Cloudflare account and network access in development.

A session that needs Chromium, such as `browser.open({ require: ['liveHandoff'] })`, needs `@cloudflare/playwright` and `playwright-core`. Actions and Kitesurf sessions do not need them.

## Low-level clients

`createBrowser()` takes a driver that you choose: `cloudflareBrowser()`, `localBrowser()`, or `cdpBrowser({ url })` from `vite-hub/browser/drivers/cdp`. Use it when your code owns the session and its cleanup.

## Builds without Browser

An app that deploys to several hosts can import Browser on all of them. When the build turns Browser off, calls fail with `BROWSER_UNAVAILABLE`. The message names the host, the reason, and the fix. Call `isBrowserAvailable()` first to branch:

```ts [server/browsers/check-example-domain.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  run: async (_input, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    const { page } = session
    await page.goto('https://example.com')
    return { found: (await page.locator('h1', { hasText: 'Example Domain' }).count()) > 0 }
  },
})
```

```ts [server/api/check-example-domain.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { isBrowserAvailable, useBrowser } from 'vite-hub/browser'

export default defineEventHandler(async () => {
  if (!isBrowserAvailable()) return { found: null }
  const [error, result] = await useBrowser('check-example-domain').run()
  if (error) throw error
  return result
})
```

`isBrowserAvailable()` checks that the build enables Browser and that Browser Run has a binding or a remote-only host has `BROWSER_CDP_URL`. On a local Chromium host, it returns `true` before looking for Chromium. If it cannot find Chromium when you open a session, the call gives `BROWSER_CHROMIUM_NOT_FOUND`.

## Related guides

Read [Cloudflare Browser Run](/docs/browser/cloudflare-browser) for binding setup and a rendered HTML check.

[Tidepool](https://github.com/vite-hub/tidepool) takes Chromium screenshots on Browser Run, a CDP URL, a sidecar, or local Chromium.
