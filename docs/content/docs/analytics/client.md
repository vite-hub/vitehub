---
title: Track events from the browser
description: Automatic page views, custom browser events with track(), browser route checks and status codes, and setup for frameworks without index.html.
navigation.title: Client
navigation.order: 8
icon: i-lucide-globe
---

Browser events are sent with `POST <base>/_vitehub/analytics` using `fetch(..., { keepalive: true })`. Because the request goes to your own server, the client never holds provider API keys.

## Automatic page views

With `pageviews: true` (the default), ViteHub records a `pageview` event when a page loads and each time the URL pathname changes:

- **Nuxt**: ViteHub adds a client-only plugin (`vite-hub:analytics`) that calls `trackPageviews()`.
- **Vite apps with `index.html`**: ViteHub injects a `<script type="module">` into `<head>` that calls `trackPageviews()`.

`trackPageviews()` handles browser navigation details automatically:

- If the browser is prerendering the page (`document.prerendering === true`), it waits for `prerenderingchange` before sending the first `pageview`.
- It wraps `history.pushState` and `history.replaceState`, and listens to `popstate`, sending a new `pageview` only when `location.pathname` changes. Changing only query parameters or the hash does not send a second `pageview`.
- On the first load, it sends `document.referrer`. On client-side navigations, it sends `location.origin` as the referrer so the server treats the navigation as internal (`referrer: null`) instead of repeating the original external referrer on every page.
- Calling `trackPageviews()` more than once does nothing.

Set `pageviews: false` in `vitehub({ analytics: { pageviews: false } })` to disable automatic page views.

## Track custom browser events

Import `track` from `vite-hub/analytics/client` to record user actions from any component or script:

```ts [app/lib/pricing.ts]
import { track } from 'vite-hub/analytics/client'

export function onUpgradeClick(plan: 'pro' | 'team') {
  track('signup_opened', { plan })
}
```

- `track(name, props?)` returns `void` and never throws. Network errors and blocked requests are ignored so analytics never breaks the page.
- On the server (`typeof window === 'undefined'`), `track()` does nothing, so it is safe to import in universal code.
- `props` follows the same limits as `analytics.track()`: up to 30 flat properties of strings (at most 1,000 characters), finite numbers, booleans, or `null`.
- When [Auth](/docs/auth) is enabled in your app, the browser route reads the session only if the request carries a `Cookie` header and attaches the signed-in user's ID automatically.

## What the browser route refuses

Every browser event posts JSON `{ name, props, url, referrer }` to `POST <base>/_vitehub/analytics`. Every reply sets `Cache-Control: no-store`. The route runs these checks in order before writing to the driver:

| Condition | HTTP status | Event stored |
| --- | --- | --- |
| `Origin` does not match the app origin, or `Sec-Fetch-Site` is present and not `same-origin` | `403` | No |
| Empty `User-Agent`, or an automated agent (crawlers, monitors, `curl/`, `wget/`, headless browsers, HTTP libraries) | `204` | No |
| Client address exceeded 120 events in 1 minute (in-memory per server process; IPv6 grouped by `/64`) | `429` (with `Retry-After`) | No |
| Request body larger than 16,384 bytes (16 KiB) | `413` | No |
| Invalid JSON, missing required fields (`name`, `url`, `referrer`, `props`), or invalid event name/properties (`ANALYTICS_EVENT_INVALID`), or a name that starts with `vitehub.` or `$` | `400` | No |
| Analytics is not installed on the server | `503` | No |
| Driver threw an error (logged to the server console) | `502` | No |
| Valid event recorded | `204` | Yes |

Because `403` checks `Origin` against the request origin, apps running on Node behind a TLS-terminating reverse proxy should enable `trustProxy: true` (or `VITEHUB_TRUST_PROXY=1`) so the server sees the public `https:` origin and the client's real address.

The route has no login, so anyone who opens your site can send it any other event name with any properties. Record events you act on, such as a payment, from the server with [`analytics.track()`](/docs/analytics/server-api). Names that start with `vitehub.` belong to ViteHub's own primitives, and names that start with `$` are commands in PostHog, such as `$identify`.

## Other frameworks

Automatic page view injection runs in Nuxt and in Vite apps that serve an `index.html`. If your framework renders HTML on the server without `index.html` and outside Nuxt, call `trackPageviews()` once in your client entry file:

```ts [src/entry-client.ts]
import { trackPageviews } from 'vite-hub/analytics/client'

trackPageviews()
```

`trackPageviews()` does nothing on the server and ignores repeat calls, so it is safe to call from a shared client bootstrap.
