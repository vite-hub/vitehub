---
description: Off Cloudflare, a Browser action accepts the portable options only. Open a session with browser.open() for other page steps.
---

Off Cloudflare, local Chromium and remote CDP run each Browser action in a page session. The action needs a `url` and accepts only the portable options: `timeout` (navigation, in milliseconds), `viewport`, `userAgent`, `waitForSelector` (`{ selector, timeout? }`), `screenshotOptions` (`type`, `quality`, `fullPage`), and `elements` for `scrape()`. Other Browser Run options, such as `authenticate` or `gotoOptions`, fail with this code instead of being ignored. For other page steps, open a session with `browser.open()`. Cloudflare Browser Run accepts all of its options.
