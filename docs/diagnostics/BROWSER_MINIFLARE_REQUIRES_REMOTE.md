---
description: Use Cloudflare Browser Run from Miniflare or switch Nitro to the Node runner to start a local Chromium process.
---

Miniflare runs your app in workerd, which cannot start a local Chromium process. Set `browser: { remote: true }` in `vitehub()` or pass `{ remote: true }` to `hubBrowser()` to use hosted Browser Run. To keep using local Chromium, set Nitro's `devServer.runner` to `node-worker`.
