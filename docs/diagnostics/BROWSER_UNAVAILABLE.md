---
description: "Fix BROWSER_UNAVAILABLE in ViteHub. The build does not turn on Browser, or the host has no Browser driver."
seo.title: "BROWSER_UNAVAILABLE: no Browser on this host"
---

`runBrowser()` returns `BROWSER_UNAVAILABLE` with status `503` when the build does not turn on Browser, or when the host has no Browser driver. `error.data` has the `host`, the `reason`, and the `fix`.

## Why it happens

- The build sets `browser: false`.
- On Cloudflare, the Worker has no Browser Run binding.
- On Vercel, or with the `cdp` driver, `BROWSER_CDP_URL` is not set.

`useBrowser()` and `runBrowserContent()` return `BROWSER_CONTENT_FAILED` with this error in `error.cause`.

## Fix it

Do what `error.data.fix` says. To support builds without Browser, call `isBrowserAvailable()` first and branch.

## Related

- [Builds without Browser](/docs/browser/hosts#builds-without-browser)
- [Configure Browser](/docs/browser/configure)
