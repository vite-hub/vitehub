---
description: "Fix BROWSER_PAGE_CRASHED in ViteHub. The browser engine stopped the page, so the Browser Session cannot run more page steps."
seo.title: "BROWSER_PAGE_CRASHED: the browser stopped the page"
---

A page step, such as `page.goto()`, `page.evaluate()`, `page.addStyle()`, or `page.screenshot()`, fails with `BROWSER_PAGE_CRASHED` when the browser engine stops the page. Each later step on the same page fails with the same error. A Browser Definition that does not catch it returns `BROWSER_RUN_FAILED` with this error in `error.cause`. If session cleanup also fails, `error.cause` is an `AggregateError` and the page crash is its first error (`error.cause.errors[0]`).

## Why it happens

- On Cloudflare, a session without `require` uses Kitesurf. Kitesurf cannot run some pages, such as pages with heavy scripts. Kitesurf stops the page and answers each command with `session is dead`. The message gives the reason from Kitesurf, such as `page engine crashed (Maximum call stack size exceeded)`.
- On Chromium, the page process crashed, for example because it ran out of memory.

## Fix it

On Cloudflare, open the session with full Chromium on Browser Run:

```ts [server/browsers/heavy-page.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open({ require: ['fullChromium'] })
    if (error) throw error
    const { page } = session
    await page.goto(input.url)
    return await page.content()
  },
})
```

A Chromium session needs `@cloudflare/playwright` and `playwright-core`. See [Configure Browser](/docs/browser/configure#ask-for-what-a-session-needs).

On Chromium, open the page again in a new Browser Session. If the same page crashes each time, check its memory use.
