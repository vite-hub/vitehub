---
description: Fix a vitehub.config.ts that throws when it loads or that has no object as its default export.
---

ViteHub stops the build when it cannot use the `vitehub.config.ts`, `.mts`, `.js`, or `.mjs` file in the project root. The error names the file and tells why:

- The file throws when ViteHub loads it, for example because of a syntax error or a missing import.
- The file has no default export.
- The default export is not a plain object, for example an array or a function.

## Fix it

- Export the options as the default export:

  ```ts [vitehub.config.ts]
  import { defineVitehubConfig } from "vite-hub"

  export default defineVitehubConfig({ kv: true })
  ```

- If the file throws, fix the error in the message. Run `node vitehub.config.ts` to see the full stack.
- If you do not want the file, delete it and pass the options to `vitehub()` in `vite.config.ts` or to `vitehub:` in `nuxt.config.ts`. See [Config file](/docs/reference/config-file).
