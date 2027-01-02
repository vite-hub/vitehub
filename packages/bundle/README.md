# @vite-hub/bundle

Bundle reports for ViteHub apps. After a production build, one command tells you, or your Agent, how big the client and the server are, how much code loads at startup, and why each package is in the output.

```ts
// vite.config.ts
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({ bundle: true })],
})
```

In Nuxt 5, set `vitehub: { bundle: true }` in `nuxt.config.ts`.

Read the [Bundle docs](https://vitehub.dev/docs/bundle) for a tutorial, the checks, and the full reference.

```sh
vite build                         # or nuxt build
vitehub bundle                     # client and server size, startup size, largest groups
vitehub bundle --json              # the full report
vitehub bundle why @libsql/client  # the import chain from the entry to the package
vitehub bundle why /docs/kv         # what a first visit to this page loads (Nuxt)
```

## User reference

- [Read the bundle report](https://vitehub.dev/docs/bundle/report) for client/server/startup totals, groups, `why`, Nuxt route estimates (`client.routesUnavailable`), `--against`, and `.vitehub/bundle-root.json`.
- [Bundle checks](https://vitehub.dev/docs/bundle/checks) for `BUNDLE_STARTUP_UNUSED`, `BUNDLE_HOST_SIZE_LIMIT`, CI exit codes, and the `vitehub:bundle:rules` Nitro hook.
- [Bundle reference](https://vitehub.dev/docs/bundle/reference) for CLI flags, files, and code exports (`readBundleReport()`, `explainBundleTarget()`, `explainBundleRouteTarget()`, `readSavedBundleReport()`, `compareBundleReports()`).

## Contributor contracts

- **Console and MCP operations**: The Console and ViteHub MCP read the report through two dev-server operations: `bundle.report` returns what `vitehub bundle --json` prints, and `bundle.why` with `{ target }` returns what `vitehub bundle why <target> --json` prints. Development builds are not measured; run a production build first. A deployed server has no project files and answers `BUNDLE_DEV_SERVER_REQUIRED`; without a report, the operations answer `BUNDLE_REPORT_MISSING`. Access to the `bundle` Console section allows both.
- **Vite and Nuxt plugin hooks**: `@vite-hub/bundle/vite` exports `hubBundle()`, the plugin that `vitehub({ bundle })` adds. It is for `vitehub()` and library authors; an app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). In `writeBundle` it reads Rolldown's `chunk.modules[id].renderedLength` and `getModuleInfo()`, and in Nuxt 5 hooks Nitro's `build:config`. `vite-hub/nuxt` passes resolved `app.pages` and `app.layouts` to `api.setRoutes()` on the Bundle plugin. Custom coordinators running build phases in separate processes must pass the same fresh `buildId` to `hubBundle({ buildId })` in every phase.
