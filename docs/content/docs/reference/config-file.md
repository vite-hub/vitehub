---
title: Config file
description: Put ViteHub options in an optional vitehub.config.ts that Vite, Nuxt, and the ViteHub CLI all load, and see where each option comes from.
navigation.order: 55.5
navigation.group: Build
icon: i-lucide-file-cog
---

Pass ViteHub options to `vitehub()` in `vite.config.ts`, or set `vitehub:` in `nuxt.config.ts`. That is the main path, and the other docs pages use it.

You can also put the options in a `vitehub.config.ts` file. The file is optional. Use it when you want the ViteHub options in one file that does not depend on the framework, or when one team owns the ViteHub options and another team owns the Vite or Nuxt config.

## The file

Put `vitehub.config.ts` in the project root, next to `package.json`. Export the options as the default export.

```ts [vitehub.config.ts]
import { defineVitehubConfig } from "vite-hub"

export default defineVitehubConfig({
  host: "cloudflare",
  kv: true,
})
```

`defineVitehubConfig()` returns its argument. It only gives the options their type, `ViteHubOptions`. A plain object as the default export also works. In this file, the `vite-hub` import gives only `defineVitehubConfig` and types. Other packages and local files import as usual.

ViteHub looks for these names, in this order, and uses the first one that exists:

1. `vitehub.config.ts`
2. `vitehub.config.mts`
3. `vitehub.config.js`
4. `vitehub.config.mjs`

ViteHub looks only in the project root. It does not look in parent folders. When there is no file, ViteHub reads nothing and the build costs the same as before.

You still register ViteHub in the framework. The file adds options, but it does not add the plugin or the module.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
})
```
:::
:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub()],
})
```
:::
::

## Merge order

ViteHub merges the options in this order. A later layer wins over an earlier one.

1. `vitehub.config.ts`
2. `vitehub:` in `nuxt.config.ts` (Nuxt only)
3. Inline options: `vitehub({ ... })` in Vite, or the inline options of the module in Nuxt

The merge follows these rules:

- Objects merge key by key. `kv: { driver: "redis" }` in the file and `kv: { base: "app" }` inline give `kv: { driver: "redis", base: "app" }`.
- Arrays and functions are replaced, not merged.
- `false` in a later layer turns off a feature that an earlier layer turns on.
- `true` in a later layer keeps the options object of an earlier layer.
- A key that is `undefined` does not change the value of an earlier layer.

For example, the file turns KV on, and the framework config turns it off for this app:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: { kv: false },
})
```
:::
:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ kv: false })],
})
```
:::
::

ViteHub checks the options of the file with the same rules as inline options. An unknown key fails with `VITE_HUB_UNKNOWN_OPTION`. A file that throws, or that has no object as its default export, stops the build with [`VITE_HUB_CONFIG_FILE_INVALID`](/docs/development/diagnostics/vite_hub_config_file_invalid).

## Development

ViteHub loads the file each time the config loads. When you change the file during development, the server restarts:

- In Vite, the ViteHub plugin watches the file and restarts the Vite server.
- In Nuxt, the module adds the file to `watch`, so Nuxt restarts.

## Inspect the final options

`vitehub inspect config` prints the final options and the layer that set each top-level option. The layer is `file`, `nuxt.config`, `inline`, or `default`. `default` is a value that ViteHub picks when no layer sets it, such as the detected `host`.

```bash [Terminal]
pnpm vitehub inspect config
pnpm vitehub inspect config --json
```

```txt [Output]
Config file: vitehub.config.ts

OPTION  SOURCE  VALUE
host    default "node"
kv      file    true
```

`--json` prints `{ "file", "options", "sources" }`. `file` is the path from the project root, or `null`. The CLI hides values under secret keys, such as `token` or `password`.

In code, `loadVitehubConfig(root)` from `vite-hub` reads the file of a project root. It returns `{ file, options }`. `file` is the absolute path, or `undefined` when the project has no file.

```ts [scripts/print-config.ts]
import { loadVitehubConfig } from "vite-hub"

const { file, options } = loadVitehubConfig(process.cwd())
console.log(file ?? "no vitehub.config.ts", options)
```

## Tools that read the file

The build loads the file with jiti and runs it. `vitehub status`, `vitehub add`, `vitehub remove`, and the doctor do not run it. They parse the file and read the object literal of the default export, or the object that you pass to `defineVitehubConfig()`. They use the same merge order as the build, so they see the same options.

- `vitehub status` reads the file as the lowest layer. A feature that only the file turns on is `on`. With `--json`, `config.vitehubConfig` is the name of the file. When the default export is not an object literal, such as a variable or a function call, the keys that the framework config does not set are `unknown`.
- `vitehub add` writes a new key to `vite.config.ts` or `nuxt.config.ts`, as before. A feature that the file already turns on gives no change. When the file sets a key such as `kv: false` and a higher layer does not override it, `add` edits the key in the file. If the CLI cannot safely determine where to make an effective edit, it asks you to edit the config manually.
- `vitehub remove` removes the key from each file that sets it, so a lower layer cannot turn the feature on again.
- The doctor checks the selected file with [VHUB0031](/docs/reference/doctor-rules#vhub0031). [VHUB0040](/docs/reference/doctor-rules#vhub0040) recommends putting owner-plugin options in the file only when the file already sets the key and no higher layer overrides it. The Database checks use the effective Database setting.

## When to use the file

| You want | Put the options in |
| --- | --- |
| The usual setup for one app | `vitehub()` or `vitehub:` in `nuxt.config.ts` |
| One place for the ViteHub options, whatever the framework | `vitehub.config.ts` |
| A shared default that one app changes | `vitehub.config.ts`, and the change inline |

Keep each option in one place when you can. `vitehub inspect config` shows which layer won when an option is in more than one place.
