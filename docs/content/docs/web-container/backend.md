---
title: Give an app a backend
description: Let code in a WebContainer call HTTP and WebSocket APIs through named connections on your server, without the code seeing a host or a secret.
navigation.title: Backend
navigation.order: 5
icon: i-lucide-server
---

An app in a WebContainer runs in the reader's browser. It cannot keep a secret, and the code that it runs may come from anyone. `vite-hub/web-container/gateway` gives that code a backend that you control: you name the connections on your server, and the code asks for a connection by its name. It never picks a host, and it never sees the headers that the connection adds.

## Add the gateway

Store a grant for each container that you start. A grant says which connections a container can use, from which origin, and until when:

```ts [server/utils/grants.ts]
import type { WebContainerGatewayGrant } from 'vite-hub/web-container/gateway'

// Use a store that all server instances read, such as KV, when the app runs on more than one instance.
export const grants = new Map<string, WebContainerGatewayGrant>()

export function grantContainer(token: string, origin: string): void {
  grants.set(token, { id: token, origin, connections: ['crm'], expiresAt: Date.now() + 60 * 60 * 1000 })
}
```

Then mount the gateway below one path:

```ts [server/routes/_gateway/[...path].ts]
import { createWebContainerGateway } from 'vite-hub/web-container/gateway'
import { grants } from '../../utils/grants'

export default createWebContainerGateway({
  base: '/_gateway',
  connections: {
    crm: {
      type: 'http',
      url: 'https://api.crm.example.com/v2',
      headers: { Authorization: () => `Bearer ${process.env.CRM_TOKEN}` },
    },
  },
  authorize(request) {
    const token = /(?:^|;\s*)gateway=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
    return token ? grants.get(token) : undefined
  },
})
```

The code in the container now calls `https://your-site.example.com/_gateway/crm/contacts?page=2`, and the gateway sends `GET https://api.crm.example.com/v2/contacts?page=2` with the `Authorization` header of the connection. A WebSocket to the same address goes to `wss://api.crm.example.com/v2/contacts`.

With the [Vivari runtime](/docs/web-container/vivari), the app's pages are on your origin, and their requests go to the server in the container. Pass `networkPaths: ["/_gateway/"]` to `prepareVivariAssets()` or `vivariVitePlugin()` to let the pages call the gateway too.

A header value can be a function. The gateway calls it for each request, so a token can rotate without a restart.

To accept WebSockets, turn on Nitro WebSockets:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts] fragment
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  nitro: { features: { websocket: true } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  nitro: { features: { websocket: true } },
  plugins: [vitehub()],
})
```
:::
::

The gateway is a `{ fetch(request) }` object, so it also runs outside Nitro. For a WebSocket upgrade, `fetch()` returns a response that carries [crossws](https://crossws.h3.dev) hooks, which h3 and `crossws/server` use to open the socket.

## Send the grant

`authorize()` gets each request and returns its grant, or `undefined` to refuse it. Send the grant token in a cookie or in the `Authorization` header. The gateway removes both before the request leaves your server, so the upstream never sees them. A browser WebSocket cannot set headers, so a WebSocket needs the cookie. When the container page and the gateway are on different sites, set the cookie with `SameSite=None; Secure; Partitioned`.

When the users of an API sign in with their own token, set `forwardAuthorization: true` on its connection. The gateway then sends the caller's `Authorization` header to that upstream, unless the connection sets its own. Send the grant in a cookie in that case, because a grant in `Authorization` would reach the upstream too.

Do not put the token in the query string. The gateway sends the query to the upstream.

## Security model

The gateway assumes that the code in the container is hostile.

- **Names, not hosts.** The code can only use a connection that you named and that its grant lists. Any other name gets `403`, defined or not, so the code cannot find out which names you use.
- **The path stays inside the connection.** The gateway refuses a path with `.` or `..` segments, encoded or not, an encoded `/` or `\`, a double slash, or a control character, with `400`. `/_gateway/crm/../admin` cannot reach `/admin`, and `/_gateway/crm//other.example.com` cannot reach another host.
- **Grants expire.** A request after `expiresAt` gets `401`. A response that still streams ends at `expiresAt`, and an open WebSocket closes with code `1008`.
- **Origin is checked.** `origin` is the exact origin that the requests come from. A request with another `Origin` gets `403`. A WebSocket without an `Origin` is refused. An HTTP request without an `Origin` is accepted only when it is not from a browser, or when the browser marks it `Sec-Fetch-Site: same-origin` and its `Host` is that of `origin`. The gateway trusts every page on the granted origin, so give each container its own origin when you can.
- **Your headers win.** The gateway removes the caller's `Cookie`, `Authorization`, `Origin`, `Referer`, forwarding, `Sec-*` and hop-by-hop headers, and then sets the headers of the connection. The caller cannot replace them. Only a connection with `forwardAuthorization` keeps the caller's `Authorization`. It also removes the headers that proxies commonly use for the signed-in user and the original URL, such as `Remote-User`, `X-Auth-Request-*` and `X-Original-URL`. Other custom headers pass, so if your API trusts one, set it in `headers`.
- **The upstream cannot set state on your site.** The gateway removes `Set-Cookie`, CORS, caching, `Strict-Transport-Security`, `Clear-Site-Data` and `Content-Security-Policy` headers from the upstream response. It sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`, so an upstream HTML page cannot run as your site.
- **Redirects are not followed.** A redirect to a URL inside the connection becomes a gateway path. Any other redirect gets `502`, and the gateway does not show its target, because a target can contain a credential.
- **Secrets stay out of errors.** Error responses, close reasons and logs name the connection and an error code. They never contain a URL or a header value. A connection URL with a user name or password is refused when the gateway starts: put credentials in `headers`.

The gateway does not open raw TCP connections, and it does not cache responses.

## CORS

The gateway answers CORS for the grant's `origin` only, with credentials. It never sends `Access-Control-Allow-Origin: *`. A preflight does not carry cookies, so the gateway answers it from the `Origin` alone: it repeats the origin and the requested method and headers, and does not contact the upstream. The real request is then checked against the grant.

## Limits

```ts [server/routes/_gateway/[...path].ts] fragment
createWebContainerGateway({
  connections,
  authorize,
  limits: { sockets: 16, messageBytes: 1024 * 1024 },
})
```

| Limit | Default | When it is reached |
| --- | --- | --- |
| `sockets` | `16` open WebSockets for each grant `id` | A new WebSocket gets `429`. Each server process counts its own sockets. |
| `messageBytes` | 1 MiB, in each direction | The WebSocket closes with code `1009`. |

An open WebSocket without messages stays open until its grant expires, so an app can listen to a feed that is quiet for a long time.

A connection without a reply gets `502`. On Cloudflare Workers, the WebSocket handshake to the upstream does not send the connection's headers. Use HTTP connections there, or an upstream that does not need headers on its WebSocket.
