---
title: Browser server API
description: Define and run browser work from server code, keep a page session open, and hand off a live session.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Start with Browser Definitions, one file per browser task. Use Browser actions for one stateless call, and low-level sessions to own the provider and cleanup.

## Public imports

| Import | Use |
| --- | --- |
| `defineBrowser`, `runBrowser` from `vite-hub/browser` | Declare and run Browser Definitions. |
| `useBrowser`, `runBrowserContent` from `vite-hub/browser` | Run one stateless action and get `[error, data]`. Off Cloudflare, only `content` works. |
| `isBrowserAvailable` from `vite-hub/browser` | Check whether this build enables Browser. See [Builds without Browser](/docs/browser/hosts#builds-without-browser). |
| `createBrowser` from `vite-hub/browser` | Create a low-level Browser Client. |
| `cloudflareBrowser` from `vite-hub/browser/providers/cloudflare` | Low-level Cloudflare Browser Run driver. |
| `localBrowser` from `vite-hub/browser/providers/local` | Low-level local Chromium driver for trusted Node hosts. |
| `cdpBrowser` from `vite-hub/browser/providers/cdp` | Low-level driver for a remote Chromium over CDP. Attach with the `cdp()` controller. |
| `playwright`, `cdp` from `vite-hub/browser/controllers/playwright` and `vite-hub/browser/controllers/cdp` | Attach Playwright or CDP to a low-level session. |
| `hubBrowser` from `@vite-hub/browser/vite` | The plugin that `vitehub({ browser })` adds, for `vitehub()` and library authors. |

Libraries and custom Vite setups import the same APIs from `@vite-hub/browser` and its subpaths. The package needs Node.js 24.15 or newer.

## Definition API

| API | Description |
| --- | --- |
| `defineBrowser({ handler, viewport?, userAgent?, extensions? })` | Defines one browser task. The handler gets `(input, { browser })`. `viewport`, `userAgent`, and `extensions` apply to each page that `browser.open()` opens. |
| `browser.content(input, options?)` | Returns the rendered HTML as text, or Markdown with `{ format: 'markdown' }` on Browser Run. |
| `browser.open(options?)` | Opens a page session for this run. ViteHub closes it for you. `session.inspect().features.extensions` tells if the session loaded the extensions. |
| `session.page.goto(url, options?)` | Goes to a URL and waits for the page to load. |
| `session.page.locator(selector, options?)` | Creates a locator with `click()`, `count()`, `fill()`, `inputValue()`, and `waitFor()`. |
| `session.page.press(key)` | Presses a keyboard key on the page. |
| `session.page.screenshot(options?)` | Returns the image bytes as a `Uint8Array`. Options: `type` (`'png'`, `'jpeg'`, or `'webp'`), `quality`, `fullPage`, and `scale`. |
| `session.page.evaluate(fn, arg?)` | Runs a function or an expression string in the page and returns its JSON value. |
| `session.page.addInitScript(fn, arg?)` | Runs a function or a source string in each new document, before the scripts of the page. |
| `session.page.addStyle(css)` | Adds CSS to the current document. |
| `session.page.setCookies(cookies)` | Sets cookies. Each cookie has `name`, `value`, and `url` or `domain`. |
| `session.inspect()` | Returns the session id, state, features, and expiry, the same on every provider. |
| `session.close()` | Releases the controller and provider session. Parallel calls share one cleanup. |
| `runBrowser(name, input)` | Runs a Definition with typed input and returns `[error, data]`. `data` is the value that the handler returned. It never throws. |

## Browser actions

Call a Browser action directly when you do not need a page session:

```ts [server/render-og.ts]
import { runBrowserContent } from 'vite-hub/browser'

const [error, html] = await runBrowserContent('https://example.com')
if (error) throw error
```

On Cloudflare Browser Run, read a page as Markdown to give it to a model or a search index:

```ts [server/read-page.ts]
import { runBrowserContent } from 'vite-hub/browser'

const [error, markdown] = await runBrowserContent('https://example.com', { format: 'markdown' })
if (error) throw error
```

Take a screenshot or a PDF as bytes:

```ts [server/api/screenshot.get.ts]
import { useBrowser } from 'vite-hub/browser'
import { toResponse } from 'vite-hub/runtime'

export default defineEventHandler(async () => {
  const [error, png] = await useBrowser().screenshot('https://example.com')
  if (error) return toResponse(error)
  return new Response(png, { headers: { 'content-type': 'image/png' } })
})
```

Each method of `useBrowser()` returns `[error, data]` and never throws. `screenshot()` and `pdf()` return a `Uint8Array`. `content()` and `markdown()` return text. `links()` returns the URLs as `string[]`. `json()`, `scrape()`, `snapshot()`, and `accessibilityTree()` return the `result` of the Browser Run answer. `runBrowserContent(input, options?)` returns `[error, text]`. `options.format` defaults to `'html'`. The text is the page HTML or Markdown, even when Browser Run answers with a JSON `{ success, result }` body. A failed request returns [`BROWSER_CONTENT_FAILED`](/docs/browser/diagnostics/browser_content_failed). Inspect `error.cause` on the server for the provider's JSON error body or an underlying error, such as a missing binding. Public error responses omit the cause.

On Cloudflare Browser Run, pass a URL string or an object with `url` and provider options. Browser Run supports `accessibilityTree`, `content`, `json`, `links`, `markdown`, `pdf`, `scrape`, `screenshot`, and `snapshot`.

On the local and remote CDP drivers, only `content` is available. Pass a URL string or `{ url, timeout }`. The optional navigation timeout is an integer from 1 to 300,000 milliseconds and defaults to 30,000. Other options, such as `waitForSelector`, and other actions fail with `BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN`. With `runBrowserContent()`, this diagnostic is in `error.cause`. Use `browser.open()` for steps such as waiting for a selector or taking a screenshot.

In a Browser Definition, use `browser.content(input, options?)`, or call `useBrowser()` for the other actions. Definitions do not expose the provider method.

## Keep a page session open

Use `browser.open()` to do several things on one page. ViteHub closes the session when the handler ends. Call `session.close()` to close it sooner.

```ts [server/browsers/page-title.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  handler: async (input: { url: string }, { browser }) => {
    const session = await browser.open()
    await session.page.goto(input.url)
    await session.page.locator('main').waitFor()
    return await session.page.locator('h1').count()
  },
})
```

Navigation and clicks run one at a time, because each can replace the page. A timeout that leaves the page state unclear makes the page invalid, and later calls do not reuse it.

## Take a screenshot

This Definition opens a page as a returning visitor, hides cookie banners, and returns a full-size JPEG and a small copy for a vision model:

The scaled preview needs Chromium. On Browser Run, [set `browser: { engine: 'chromium' }` and install the Chromium peers](/docs/browser/configure#choose-a-session-engine). Local and remote Chromium need no engine option.

```ts [server/browsers/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  viewport: { width: 1280, height: 800 },
  userAgent: 'Mozilla/5.0 (compatible; ScreenshotJob/1.0)',
  handler: async (input: { url: string }, { browser }) => {
    const { page } = await browser.open()
    await page.setCookies([{ name: 'cookie_consent', value: 'accepted', url: input.url }])
    await page.addInitScript(() => localStorage.setItem('cookie_consent', 'accepted'))
    await page.goto(input.url, { timeoutMs: 30_000 })
    await page.addStyle('[id*="cookie" i], [class*="consent" i] { display: none !important }')
    return {
      image: await page.screenshot({ type: 'jpeg', quality: 80 }),
      preview: await page.screenshot({ type: 'jpeg', quality: 60, scale: 0.5 }),
    }
  },
})
```

- `viewport` sets the page size in CSS pixels. A screenshot without `fullPage` has this size, here 1280 by 800.
- `scale: 0.5` gives half the width and half the height, here 640 by 400.
- `quality` is an integer from 0 to 100, for JPEG and WebP only. The default `type` is `'png'`.
- `addInitScript()` runs in each document that loads after the call, before the scripts of the page. It does not run in the current document, so call it before `goto()`.
- `addStyle()` changes the current document only. A `Content-Security-Policy` of the page does not block it.
- `evaluate()` and `addInitScript()` send the function source to the page. The function cannot use server variables: pass a JSON value as the second argument, as in `page.evaluate(selector => document.querySelectorAll(selector).length, 'img')`.
- `setCookies()` takes `url`, or `domain` and an optional `path`. `expires` is Unix time in seconds. The page sends the cookies from the next request.

The default Browser Run engine, Kitesurf, takes unscaled screenshots and accepts quality from 1 to 100. Each viewport side must be from 16 to 2560 pixels, and the viewport can have at most 2560 × 1440 pixels. For a larger viewport, `browser.open()` throws `BROWSER_DEFINITION_INVALID` before it opens the page, because Kitesurf would use a smaller size without an error. Use Chromium for a larger viewport. Omit `scale` or set it to `1` for captures on Kitesurf.

On Kitesurf, the requested viewport takes effect on the first navigation. Wait for `page.goto()` before you measure the viewport. Before navigation, `innerWidth` and `innerHeight` can still give the default size.

Invalid or unsupported screenshot options fail with [`BROWSER_SCREENSHOT_OPTIONS_INVALID`](/docs/browser/diagnostics/browser_screenshot_options_invalid). `defineBrowser(handler)` with only a function fails with [`BROWSER_DEFINITION_INVALID`](/docs/browser/diagnostics/browser_definition_invalid). Move the function to `handler`.

## Load extensions

Local Chromium can load unpacked Chromium extensions, such as an extension that accepts cookie banners. Each path is a folder with a `manifest.json`, absolute or relative to the working directory of the server. Do not use commas in these paths.

```ts [server/browsers/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  viewport: { width: 1280, height: 800 },
  extensions: { paths: ['./extensions/cookie-banners'], required: false },
  handler: async (input: { url: string }, { browser }) => {
    const session = await browser.open()
    await session.page.goto(input.url)
    if (!session.inspect().features.extensions) {
      await session.page.addStyle('[id*="cookie" i], [class*="consent" i] { display: none !important }')
    }
    return await session.page.screenshot({ type: 'jpeg', quality: 80 })
  },
})
```

- Only `localBrowser()` loads extensions. It starts a full Chromium, not the Chromium headless shell, because the headless shell cannot load extensions. `npx playwright install chromium` installs both.
- Browser Run and a remote Chromium at `BROWSER_CDP_URL` cannot load extensions. By default, `browser.open()` then fails with [`BROWSER_EXTENSIONS_UNSUPPORTED`](/docs/browser/diagnostics/browser_extensions_unsupported).
- With `required: false`, the session opens without the extensions, and `session.inspect().features.extensions` is `false`. Use it to add a fallback, as in the CSS above.
- The session reports `features.extensions: true` only after local Chromium confirms that all requested extensions are enabled.
- A build for Cloudflare, Vercel, Netlify, or Deno warns when it finds an `extensions` property directly in a `defineBrowser({ ... })` call. It does not evaluate variables or spreads to find the property.
- Google Chrome 137 and newer ignores the flag that loads extensions. Use Chromium or Chrome for Testing.

A low-level client takes the same option: `createBrowser({ driver: localBrowser() }).open({ extensions: { paths } })`.

## Low-level sessions

`createBrowser()` is for libraries and standalone code that choose the driver, attach the controller, and clean up. Use it when you need Playwright, page state that changes, downloads, or CDP.

```bash [Terminal]
pnpm add vite-hub @vite-hub/browser @cloudflare/playwright playwright-core
```

Without `vite-hub`, install `@vite-hub/browser` instead and import the same paths from `@vite-hub/browser`, `@vite-hub/browser/controllers/playwright`, and `@vite-hub/browser/providers/cloudflare`.

```ts [server/browser.ts]
import { createBrowser } from 'vite-hub/browser'
import { playwright } from 'vite-hub/browser/controllers/playwright'
import { cloudflareBrowser } from 'vite-hub/browser/providers/cloudflare'

const browser = createBrowser({
  driver: cloudflareBrowser({ binding: 'BROWSER' }),
})

const session = await browser.open()
try {
  const control = await session.attach(playwright())
  try {
    await control.client.page.goto('https://example.com')
  }
  finally {
    await control.release()
  }
}
finally {
  await session.close()
}
```

If reading the controller client or attach tracing fails, ViteHub releases the controller before `session.attach()` rejects. If that cleanup fails too, the session blocks another attach or handoff. `session.close()` retries the cleanup before it ends the provider session. If cleanup fails again, close rejects and you can retry. Detach tracing does not delay shutdown after cleanup succeeds.

For the Playwright controller on Cloudflare, install `@cloudflare/playwright` and `playwright-core`. Cloudflare builds use the `workerd` export condition and leave out the Node Playwright loader. Standalone Worker bundlers must also use `workerd`. The built-in Playwright CDP adapter needs Node.js.

`localBrowser()` from `vite-hub/browser/providers/local` starts local Chromium on a trusted host. Without `executablePath`, it finds one the same way as Browser Definitions on Node. `sandbox: false` runs Chromium without its sandbox. It supports CDP and live handoff. `playwright-core` supplies the controller but no browser. ViteHub does not sandbox this process. It rejects `idleTimeoutMs`, from `open()` or `policy`, because nothing closes an idle local Chromium. Call `session.close()` when you are done.

## Live handoff

A low-level session can pass its provider session to other code through an opaque ref tied to an audience. The default Kitesurf engine cannot do this. Use `engine: 'chromium'` on Cloudflare, or `localBrowser()`.

```ts [server/browser-handoff.ts]
import { createBrowser } from 'vite-hub/browser'
import { cdp } from 'vite-hub/browser/controllers/cdp'
import { cloudflareBrowser } from 'vite-hub/browser/providers/cloudflare'

const browser = createBrowser({
  driver: cloudflareBrowser({ binding: 'BROWSER', engine: 'chromium' }),
})

const session = await browser.open()
const control = await session.attach(cdp())

try {
  await control.client.send('Target.createTarget', {
    url: 'https://example.com',
  })
}
finally {
  await control.release()
}

const ref = await (async () => {
  try {
    return await session.handoff({
      audience: 'review-agent-run-42',
      mode: 'live',
    })
  }
  catch (error) {
    await session.close()
    throw error
  }
})()
```

The receiver calls `browser.claim(ref, { audience })` on the same Browser Client. A ref works once and only in that client and process. Use the CDP controller to keep the live page. A Playwright attachment cannot be handed off after it is released.
