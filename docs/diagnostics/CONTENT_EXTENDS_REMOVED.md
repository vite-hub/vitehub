---
description: Remove extends from defineContent(). Collections use the default store without it, and store holds the old preset options.
---

`defineContent({ extends })` and the `cms` Content preset are removed. Collections without a `workspace` use the default store, which keeps documents in Blob and Database. Change `server/content.ts` like this:

- Remove `extends: cms`.
- Move the options of `extends: [cms, { ... }]` to `store: { ... }`, and rename the inner `store` option to `type`.
- Replace `roles: true` with `authorize: cmsContentAuthorize` from `vite-hub/cms/access`.

```ts [server/content.ts]
import { defineContent } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import { cmsContentAuthorize } from "vite-hub/cms/access"
import { z } from "zod"

export default defineContent({
  authorize: cmsContentAuthorize,
  store: { repo: "owner/name", publish: "pr" },
  collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
})
```
