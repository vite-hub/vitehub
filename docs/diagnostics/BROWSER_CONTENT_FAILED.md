---
description: "Fix BROWSER_CONTENT_FAILED in ViteHub. useBrowser().content() could not read the page HTML from Browser Run or Chromium."
seo.title: "BROWSER_CONTENT_FAILED: content request failed"
---

`useBrowser().content()`, `useBrowser().markdown()`, and `browser.content()` in a Definition return `BROWSER_CONTENT_FAILED` when they cannot read the page. A Definition that throws this error returns `BROWSER_RUN_FAILED` with this error in `error.cause`.

## Why it happens

- On Cloudflare, Browser Run answered with an error, such as `422` when the page URL does not resolve.
- On Cloudflare, the request did not reach Browser Run, because the Browser binding is missing, for example in `vite dev`.
- On Node and Vercel, Chromium did not start or the page did not load. The cause is a driver error, such as `BROWSER_CHROMIUM_NOT_FOUND` or `BROWSER_CDP_URL_REQUIRED`.
- The build does not turn on Browser (`BROWSER_UNAVAILABLE`).

The message has only the HTTP status, if there is one. The reason is in `error.cause`: the JSON error body from Browser Run, or the error from before the request.

## Fix it

Read `error.cause` on the server:

```ts [server/api/page.get.ts]
import { useBrowser } from 'vite-hub/browser'
import { toResponse } from 'vite-hub/runtime'

export default {
  async fetch() {
    const [error, html] = await useBrowser().content('https://example.com')
    if (error) {
      console.error(error.cause)
      return toResponse(error)
    }
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  },
}
```

Then fix the URL or the input that the cause names, or the Browser configuration. Do not send `error.cause` to clients: it can contain credentials from the target URL. `toResponse()` omits it.

## Related

- [Server API](/docs/browser/server-api)
- [Builds without Browser](/docs/browser/hosts#builds-without-browser)
