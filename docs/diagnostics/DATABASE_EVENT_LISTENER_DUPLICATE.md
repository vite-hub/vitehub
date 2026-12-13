---
description: "Fix DATABASE_EVENT_LISTENER_DUPLICATE by giving each event listener a unique file name across your app and its layers."
---

Two files in `server/events/` share a name after ViteHub removes the extension. For example, `notify.ts` and `notify.js` both register as `notify`.

Rename one file. If you already deployed one listener, keep its name so ViteHub can still retry its saved deliveries.
