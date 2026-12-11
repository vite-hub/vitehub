---
title: Fetch URLs that users supply
navigation.title: Public fetch
description: Use publicFetch() from vite-hub/runtime/fetch to check each URL before sending it. On Node.js, it also checks DNS answers.
navigation.order: 66
navigation.group: Runtime and output
icon: i-lucide-shield-check
---

When your server fetches a URL that a user supplies, the user chooses where your server connects. A link to `http://169.254.169.254/` reads the cloud metadata service. A public name with a DNS record that points to `10.0.0.5`, or a public page that redirects to `http://localhost:5432/`, reaches a service that only your server can reach. This is server-side request forgery (SSRF).

`publicFetch()` checks the URL of each request and redirect. On Node.js it also checks the addresses returned by DNS. On hosts without DNS access, it cannot stop a public name that resolves to a private address.

```ts [server/api/preview.post.ts]
import { publicFetch } from 'vite-hub/runtime/fetch'
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ url?: unknown }>(event)
  if (typeof body?.url !== 'string') throw new HTTPError({ status: 400, message: 'Send a url.' })
  const response = await publicFetch(body.url, { signal: AbortSignal.timeout(10_000) })
  return { finalUrl: response.url, status: response.status, html: await response.text() }
})
```

Replace `fetch(url, { redirect: 'follow' })` with `publicFetch(url)`. Keep `fetch()` for URLs that your code controls, such as your own API or a provider endpoint.

Pass a URL string, a `URL`, or a `Request`. The supported options are `body`, `cache`, `headers`, `method`, `redirect`, and `signal`. Cache modes depend on the host. `only-if-cached` is not supported because it requires the `mode` option. Non-empty `integrity` metadata throws [`RUNTIME_FETCH_INTEGRITY_UNSUPPORTED`](/docs/development/runtime-diagnostics/runtime_fetch_integrity_unsupported) before the request is sent.

## What it refuses

`publicFetch()` checks each request before it sends it, and again for each redirect:

| Check | Refused |
| --- | --- |
| Scheme | Everything except `http:` and `https:`, such as `file:`, `ftp:`, and `data:`. |
| Local names | `localhost`, `*.localhost`, `*.local`, `*.internal` (such as `metadata.google.internal`), and `*.home.arpa`, with or without a trailing dot. |
| IPv4 | `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (CGNAT), `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, multicast, `240.0.0.0/4`, and the benchmark and documentation ranges. |
| IPv6 | `::`, `::1`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, and every address outside `2000::/3`. An IPv4-mapped (`::ffff:a.b.c.d`), NAT64 (`64:ff9b::/96`), or 6to4 (`2002::/16`) address is judged by the IPv4 address in it. |

The URL parser turns decimal, octal, and hexadecimal forms such as `http://2130706433/`, `http://0177.0.0.1/`, and `http://0x7f.1/` into `127.0.0.1` before the check, so these forms are refused too.

`publicFetch()` follows at most 10 redirects. It follows them itself with the rules of `fetch()`: a `303`, or a `301` or `302` after a `POST`, becomes a `GET` without a body, and a redirect to another origin drops the `Authorization`, `Cookie`, and `Proxy-Authorization` headers. `response.url` is the final URL and `response.redirected` is `true` after a redirect. With `redirect: 'manual'` it returns the redirect response, with `redirect: 'error'` it throws [`RUNTIME_FETCH_REDIRECT_REFUSED`](/docs/development/runtime-diagnostics/runtime_fetch_redirect_refused) on a redirect, and a chain of more than 10 throws [`RUNTIME_FETCH_TOO_MANY_REDIRECTS`](/docs/development/runtime-diagnostics/runtime_fetch_too_many_redirects).

A refused request throws [`RUNTIME_FETCH_BLOCKED`](/docs/development/runtime-diagnostics/runtime_fetch_blocked) before it connects. Catch it as you catch a network error:

```ts [server/lib/scan.ts]
import { publicFetch } from 'vite-hub/runtime/fetch'

export async function readTitle(url: string) {
  try {
    const html = await (await publicFetch(url)).text()
    return /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? null
  }
  catch {
    return null
  }
}
```

## What each host enforces

| Host | DNS answers | What publicFetch() checks |
| --- | --- | --- |
| Node.js: Node server, Docker, Vercel Functions on Node.js | Checked | The URL of each hop, and every address that DNS returns for its host. The connection goes to the address that it checked, so a DNS answer that changes after the check (DNS rebinding) cannot reach a private address. |
| Cloudflare Workers, Vercel Edge, and other hosts without DNS access | Not checked | The URL of each hop. A public name with a private DNS record passes the check. Cloudflare sends Worker requests from its own network, not from your servers, so the private network of your origin is not on that path. |

The package selects the Node.js build through the `node` export condition and the other build everywhere else.

## Limits

- It guards only the requests that it sends. A library that calls `fetch()` itself, a WebSocket, or a page that a [Browser](/docs/browser) opens does not go through it.
- It does not limit the time or the size of a response. Pass `signal: AbortSignal.timeout(ms)` and read the body with a limit when the URL comes from a user.
- It does not block ports. A public host can still receive a request on any port.
