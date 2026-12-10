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
| `defineBrowser`, `useBrowser(name)` from `vite-hub/browser` | Declare Browser Definitions and run them. |
| `useBrowser()` from `vite-hub/browser` | Run one stateless action and get `[error, data]`. Every driver runs every action except `json`, which needs Browser Run. |
| `isBrowserAvailable` from `vite-hub/browser` | Check whether this build enables Browser. See [Builds without Browser](/docs/browser/hosts#builds-without-browser). |
| `createBrowser` from `vite-hub/browser` | Create a low-level Browser Client. |
| `cloudflareBrowser` from `vite-hub/browser/drivers/cloudflare` | Low-level Cloudflare Browser Run driver. |
| `localBrowser` from `vite-hub/browser/drivers/local` | Low-level local Chromium driver for trusted Node hosts. |
| `cdpBrowser` from `vite-hub/browser/drivers/cdp` | Low-level driver for a remote Chromium over CDP. Attach with the `cdp()` controller. |
| `startBrowserSidecar` from `vite-hub/browser/sidecar` | Runs Chromium behind the ViteHub egress proxy in its own container, for `cdpBrowser({ egress: 'vitehub-sidecar' })`. See [Run Chromium in a sidecar container](/docs/browser/hosts#run-chromium-in-a-sidecar-container). |
| `playwright`, `cdp` from `vite-hub/browser/controllers/playwright` and `vite-hub/browser/controllers/cdp` | Attach Playwright or CDP to a low-level session. |
| `hubBrowser` from `@vite-hub/browser/vite` | The plugin that `vitehub({ browser })` adds, for `vitehub()` and library authors. |

Libraries and custom Vite setups import the same APIs from `@vite-hub/browser` and its subpaths. The package needs Node.js 24.15 or newer.

## Definition API

| API | Description |
| --- | --- |
| `defineBrowser({ run, viewport?, userAgent?, network?, extensions? })` | Defines one browser task. `run` gets `(input, { browser })`. `viewport`, `userAgent`, `network`, and `extensions` apply to each page that `browser.open()` opens. `network: 'public'` blocks private addresses: see [Network policy](/docs/browser/limits-and-errors#network-policy). |
| `browser.content(input, options?)` | Returns `[error, text]` with the rendered HTML, or Markdown with `{ format: 'markdown' }` on Browser Run. |
| `browser.open(options?)` | Opens a page session for this run and returns `[error, session]`. ViteHub closes it for you. `session.inspect().features.extensions` tells if the session loaded the extensions. |
| `session.page.goto(url, options?)` | Goes to a URL and waits for the page to load. With `{ waitUntil: 'networkidle' }`, it also waits for the browser's best-effort network idle signal. |
| `session.page.locator(selector, options?)` | Creates a locator with `click()`, `hover()`, `fill()`, `select(value)`, `count()`, `text()`, `attribute(name)`, `inputValue()`, and `waitFor()`. |
| `session.page.url()` | Returns the URL of the current page, after redirects. |
| `session.page.waitForLoad(options?)` | Waits until the document has loaded. Use it after a click that starts a navigation. |
| `session.page.pdf()` | Returns the page as PDF bytes, with its backgrounds. |
| `session.page.press(key)` | Presses a keyboard key on the page. |
| `session.page.screenshot(options?)` | Returns the image bytes as a `Uint8Array`. Options: `type` (`'png'`, `'jpeg'`, or `'webp'`), `quality`, `fullPage`, and `scale`. |
| `session.page.evaluate(fn, arg?)` | Runs a function or an expression string in the page and returns its JSON value. |
| `session.page.addInitScript(fn, arg?)` | Runs a function or a source string in each new document, before the scripts of the page. |
| `session.page.addStyle(css)` | Adds CSS to the current document. |
| `session.page.setCookies(cookies)` | Sets cookies. Each cookie has `name`, `value`, and `url` or `domain`. |
| `session.page.cookies()` | Returns the cookies that the browser sends to the URL of the current page. |
| `session.inspect()` | Returns the session `id`, `state`, `features`, `driver`, and `expiresAt` as a `Date`, the same on every driver. |
| `session.close()` | Releases the controller and provider session. Parallel calls share one cleanup. |
| `useBrowser(name).run(input)` | Runs a Definition with typed input and returns `[error, data]`. `data` is the value that `run` returned. It never throws. The handle also has the actions and `capabilities` of `useBrowser()`. |

## Browser actions

Call a Browser action directly when you do not need a page session:

```ts [server/render-og.ts]
import { useBrowser } from 'vite-hub/browser'

const [error, html] = await useBrowser().content('https://example.com')
if (error) throw error
```

On Cloudflare Browser Run, read a page as Markdown to give it to a model or a search index:

```ts [server/read-page.ts]
import { useBrowser } from 'vite-hub/browser'

const [error, markdown] = await useBrowser().markdown('https://example.com')
if (error) throw error
```

Take a screenshot or a PDF as bytes:

```ts [server/api/screenshot.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useBrowser } from 'vite-hub/browser'
import { toResponse } from 'vite-hub/runtime'

export default defineEventHandler(async () => {
  const [error, png] = await useBrowser().screenshot('https://example.com')
  if (error) return toResponse(error)
  return new Response(png, { headers: { 'content-type': 'image/png' } })
})
```

Each method of `useBrowser()` returns `[error, data]` and never throws. `screenshot()` and `pdf()` return a `Uint8Array`. `content()` and `markdown()` return text. `links()` returns the URLs as `string[]`. `scrape()` returns `{ selector, results }` for each selector, `snapshot()` returns `{ content, screenshot }` with a base64 screenshot. A Browser Run `formats` list without both of them returns `BROWSER_CONTENT_FAILED`, so call `markdown()` or `links()` for those formats. `accessibilityTree()` returns the root node `{ role, name?, children? }`, or `null` when the page has no tree or a Browser Run `root` selector matches nothing. `json()` returns the `result` of the Browser Run answer. The text of `content()` and `markdown()` is the page HTML or Markdown, even when Browser Run answers with a JSON `{ success, result }` body. A failed request returns [`BROWSER_CONTENT_FAILED`](/docs/browser/diagnostics/browser_content_failed). Inspect `error.cause` on the server for the provider's JSON error body or an underlying error, such as a missing binding. Public error responses omit the cause.

On Cloudflare Browser Run, pass a URL string or an object with `url` and provider options. Browser Run supports `accessibilityTree`, `content`, `json`, `links`, `markdown`, `pdf`, `scrape`, `screenshot`, and `snapshot`.

Off Cloudflare, local Chromium and remote CDP run every action except `json` in a page session and return the same data as Browser Run. Pass a URL string or an object with `url` and the portable options: `timeout` (the navigation timeout, an integer from 1 to 300,000 milliseconds, default 30,000), `viewport` (`{ width, height }`), `userAgent`, `waitForSelector` (`{ selector, timeout? }`, waits until the element is visible), `screenshotOptions` (`type`, `quality`, `fullPage`), and `elements` (`[{ selector }]`) for `scrape()`. Other Browser Run options and fields, such as `viewport.deviceScaleFactor`, fail with `BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN` in `error.cause` instead of being ignored. `json()` asks a model for the data, so it needs Browser Run. On the other drivers it returns `BROWSER_OPERATION_UNSUPPORTED`, and `capabilities.actions` does not list it. Use `browser.open()` for steps such as a click or a form.

In a Browser Definition, use `browser.content(input, options?)`, which returns `[error, text]`, or call `useBrowser()` for the other actions. Definitions do not expose the provider method.

## Keep a page session open

Use `browser.open()` to do several things on one page. `browser.open()` returns `[error, session]`. ViteHub closes the session when `run` ends. Call `session.close()` to close it sooner.

```ts [server/browsers/page-title.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    await session.page.locator('main').waitFor()
    return await session.page.locator('h1').count()
  },
})
```

Navigation and clicks run one at a time, because each can replace the page. A timeout that leaves the page state unclear makes the page invalid, and later calls do not reuse it.

## Take a screenshot

This Definition opens a page as a returning visitor, hides cookie banners, and returns a full-size JPEG and a small copy for a vision model:

The scaled preview needs a session that can scale. `browser.open({ require: ['scale'] })` asks for one. On Browser Run, that session uses Chromium, so [install the Chromium peers](/docs/browser/configure#ask-for-what-a-session-needs).

```ts [server/browsers/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  viewport: { width: 1280, height: 800 },
  userAgent: 'Mozilla/5.0 (compatible; ScreenshotJob/1.0)',
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open({ require: ['scale'] })
    if (error) throw error
    const { page } = session
    await page.setCookies([{ name: 'cookie_consent', value: 'accepted', url: input.url }])
    await page.addInitScript(() => localStorage.setItem('cookie_consent', 'accepted'))
    await page.goto(input.url, { timeout: '30s', waitUntil: 'networkidle' })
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
- `waitUntil: 'networkidle'` also waits for the browser's best-effort network idle signal. It does not guarantee that requests started after load are done. Chromium can send the signal before a request that a load handler starts. Kitesurf counts a fetch as done when its headers arrive, and stops waiting 5 seconds after load. If the browser does not send the signal before `timeout`, `goto()` fails. When the result needs specific content, wait for it with `page.locator(selector).waitFor()`.
- `addInitScript()` runs in each document that loads after the call, before the scripts of the page. It does not run in the current document, so call it before `goto()`.
- `addStyle()` changes the current document only. A `Content-Security-Policy` of the page does not block it.
- `evaluate()` and `addInitScript()` send the function source to the page. The function cannot use server variables: pass a JSON value as the second argument, as in `page.evaluate(selector => document.querySelectorAll(selector).length, 'img')`.
- `setCookies()` takes `url`, or `domain` and an optional `path`. `expires` is Unix time in seconds. The page sends the cookies from the next request.

A Browser Run session without `require` uses Kitesurf. Kitesurf takes unscaled screenshots and accepts quality from 1 to 100. For `scale` other than `1`, open the session with `require: ['scale']`. For quality `0`, use `require: ['fullChromium']`. A viewport larger than 2560 × 1440 pixels opens a Chromium session without `require`.

On Kitesurf, the requested viewport takes effect on the first navigation. Wait for `page.goto()` before you measure the viewport. Before navigation, `innerWidth` and `innerHeight` can still give the default size.

Invalid or unsupported screenshot options fail with [`BROWSER_SCREENSHOT_OPTIONS_INVALID`](/docs/browser/diagnostics/browser_screenshot_options_invalid). A `waitUntil` other than `'load'` or `'networkidle'` fails with [`BROWSER_GOTO_OPTIONS_INVALID`](/docs/browser/diagnostics/browser_goto_options_invalid). Times such as `timeout` of `page.goto()` and `locator.waitFor()` are duration strings, such as `'30s'`. A bare number fails with `RUNTIME_DURATION_INVALID`.

## Load extensions

Local Chromium can load unpacked Chromium extensions, such as an extension that accepts cookie banners. Each path is a folder with a `manifest.json`, absolute or relative to the working directory of the server. Do not use commas in these paths.

```ts [server/browsers/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  viewport: { width: 1280, height: 800 },
  extensions: { paths: ['./extensions/cookie-banners'], required: false },
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    if (!session.inspect().features.extensions) {
      await session.page.addStyle('[id*="cookie" i], [class*="consent" i] { display: none !important }')
    }
    return await session.page.screenshot({ type: 'jpeg', quality: 80 })
  },
})
```

- Only `localBrowser()` loads extensions. It starts a full Chromium, not the Chromium headless shell, because the headless shell cannot load extensions. `npx playwright install chromium` installs both.
- Browser Run and a remote Chromium at `BROWSER_CDP_URL` cannot load extensions. By default, `browser.open()` then returns `BROWSER_OPERATION_UNSUPPORTED`, and `capabilities.extensions` is `false`.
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

Without `vite-hub`, install `@vite-hub/browser` instead and import the same paths from `@vite-hub/browser`, `@vite-hub/browser/controllers/playwright`, and `@vite-hub/browser/drivers/cloudflare`.

```ts [server/browser.ts]
import { createBrowser } from 'vite-hub/browser'
import { playwright } from 'vite-hub/browser/controllers/playwright'
import { cloudflareBrowser } from 'vite-hub/browser/drivers/cloudflare'

const browser = createBrowser({
  driver: cloudflareBrowser({ binding: 'BROWSER' }),
})

const [openError, session] = await browser.open()
if (openError) throw openError
try {
  const [attachError, control] = await session.attach(playwright())
  if (attachError) throw attachError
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

If reading the controller client or attach tracing fails, ViteHub releases the controller before `session.attach()` returns the error. If that cleanup fails too, the session blocks another attach or handoff. `session.close()` retries the cleanup before it ends the provider session. If cleanup fails again, close rejects and you can retry. Detach tracing does not delay shutdown after cleanup succeeds.

For the Playwright controller on Cloudflare, install `@cloudflare/playwright` and `playwright-core`. Cloudflare builds use the `workerd` export condition and leave out the Node Playwright loader. Standalone Worker bundlers must also use `workerd`. The built-in Playwright CDP adapter needs Node.js.

`localBrowser()` from `vite-hub/browser/drivers/local` starts local Chromium on a trusted host. Without `executablePath`, it finds one the same way as Browser Definitions on Node. `sandbox: false` runs Chromium without its sandbox. It supports CDP and live handoff. `playwright-core` supplies the controller but no browser. ViteHub does not sandbox this process. It refuses `idleTimeout`, from `open()` or `policy`, with `BROWSER_OPERATION_UNSUPPORTED`, because nothing closes an idle local Chromium. Call `session.close()` when you are done.

### Migrate low-level Browser calls

- Replace `driver.open({ idleTimeoutMs: 120_000 })` with `driver.open({ idleTimeout: '2m' })`. Only Cloudflare Browser Run supports this option.
- Replace `session.inspect().provider` with `session.inspect().driver` to read the driver name.

Make these changes by hand. Doctor and the codemod do not apply them.

## Run a Definition outside the app

`createBrowser({ driver }).run(definition, input)` runs a Browser Definition on the driver that you choose, without the built app. Use it in a test or a script, for example with `node --test`. `browser.open()` and `browser.content()` in the Definition use this driver. The call returns `[error, result]`. When `run` throws, the error is `BROWSER_RUN_FAILED` and its `cause` is the thrown value. Only CDP drivers, `localBrowser()` and `cdpBrowser({ url })`, can run a Definition.

```ts [server/browser/capture.ts]
import { defineBrowser } from 'vite-hub/browser'

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    return { title: await session.page.title() }
  },
})
```

```ts [test/capture.test.ts]
import { createBrowser } from 'vite-hub/browser'
import { localBrowser } from 'vite-hub/browser/drivers/local'
import capture from '../server/browser/capture'

const browser = createBrowser({ driver: localBrowser() })
const [error, result] = await browser.run(capture, { url: 'https://example.com' })
if (error) throw error
console.log(result)
```

## Live handoff

A low-level session can pass its provider session to other code through an opaque ref tied to an audience. Open the session with `require: ['liveHandoff']`. The `cdp` driver cannot do this, so `open()` returns `BROWSER_OPERATION_UNSUPPORTED`.

```ts [server/browser-handoff.ts]
import { createBrowser } from 'vite-hub/browser'
import { cdp } from 'vite-hub/browser/controllers/cdp'
import { cloudflareBrowser } from 'vite-hub/browser/drivers/cloudflare'

const browser = createBrowser({
  driver: cloudflareBrowser({ binding: 'BROWSER' }),
})

const [openError, session] = await browser.open({ require: ['liveHandoff'] })
if (openError) throw openError
const [attachError, control] = await session.attach(cdp())
if (attachError) throw attachError

try {
  await control.client.send('Target.createTarget', {
    url: 'https://example.com',
  })
}
finally {
  await control.release()
}

const [handoffError, ref] = await session.handoff({
  audience: 'review-agent-run-42',
  mode: 'live',
})
if (handoffError) {
  await session.close()
  throw handoffError
}
```

The receiver calls `browser.claim(ref, { audience })` on the same Browser Client, which returns `[error, session]`. `ref.expiresAt` is a `Date`. A ref works once and only in that client and process. Use the CDP controller to keep the live page. A Playwright attachment cannot be handed off after it is released.
