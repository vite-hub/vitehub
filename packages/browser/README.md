# `@vite-hub/browser`

[![npm version](https://img.shields.io/npm/v/@vite-hub/browser)](https://npmx.dev/package/@vite-hub/browser)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/browser)](https://npmx.dev/package/@vite-hub/browser)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/browser` runs trusted server-side browser work through named Browser Definitions, stateless actions, or caller-managed sessions.

Browser Definitions pick a driver from the host: Cloudflare Browser Run on Cloudflare, a local Chromium on Node, Docker, and in dev, and a remote Chromium over CDP on Vercel.

The package requires Node.js 24.15 or newer.

## Choose the package

| Project                              | Install                                | Import from                                      |
| ------------------------------------ | -------------------------------------- | ------------------------------------------------ |
| A ViteHub application                | `pnpm add vite-hub @vite-hub/browser`  | `vite-hub/browser`                               |
| A library                            | `pnpm add @vite-hub/browser`           | `@vite-hub/browser`                              |

Use `vite-hub` with `@vite-hub/browser` for normal application code. `vite-hub` declares `@vite-hub/browser` as an optional peer dependency and keeps the Browser integration with the rest of the ViteHub deployment.

Install `@vite-hub/browser` directly in a library, or when you need explicit drivers and controllers. Choose one import family for application code so its package dependency stays clear.

## Get rendered HTML

Enable Browser on a Cloudflare deployment:

```ts
// vite.config.ts
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [
    vitehub({
      host: "cloudflare",
      browser: true,
    }),
  ],
})
```

Call a stateless action from trusted server code:

```ts
import { useBrowser } from "vite-hub/browser"

export async function checkExampleDomain() {
  const [error, html] = await useBrowser().content("https://example.com")
  if (error) throw error

  return { found: html.includes("<h1>Example Domain</h1>") }
}
```

Calling `checkExampleDomain()` through a server route, Queue, or Workflow returns:

```json
{ "found": true }
```

This example uses a fixed public URL. If a request supplies the destination, do not rely on validating only the initial URL. Set `network: "public"` and restrict browser egress at the provider or network boundary for what the driver does not check. A browser can send requests to every destination its provider can reach, and the returned page is untrusted input.

## User reference

- [Browser hosts and drivers](https://vitehub.dev/docs/browser/hosts#drivers) and [Run Chromium in a sidecar container](https://vitehub.dev/docs/browser/hosts#run-chromium-in-a-sidecar-container) for host selection, `BROWSER_CDP_URL`, `BROWSER_CDP_TOKEN`, `BROWSER_CDP_EGRESS`, `BROWSER_EXECUTABLE_PATH`, `BROWSER_SANDBOX`, and `startBrowserSidecar()`.
- [Definition API](https://vitehub.dev/docs/browser/server-api#definition-api), [Browser actions](https://vitehub.dev/docs/browser/server-api#browser-actions), [Keep a page session open](https://vitehub.dev/docs/browser/server-api#keep-a-page-session-open), and [Load extensions](https://vitehub.dev/docs/browser/server-api#load-extensions) for `defineBrowser()`, `useBrowser()`, `browser.open()`, `browser.content()`, portable action options, and unpacked extensions.
- [Ask for what a session needs](https://vitehub.dev/docs/browser/configure#ask-for-what-a-session-needs) and [Read what each driver can do](https://vitehub.dev/docs/browser/configure#read-what-each-driver-can-do) for Kitesurf vs Chromium, `require`, `useBrowser().capabilities`, and `npx vitehub inspect capabilities browser`.
- [Network policy](https://vitehub.dev/docs/browser/limits-and-errors#network-policy) and [Production checks](https://vitehub.dev/docs/browser/limits-and-errors#production-checks) for `network: "public"`, `enforce: "requests"`, egress rules, and secret handling.
- [Low-level sessions](https://vitehub.dev/docs/browser/server-api#low-level-sessions), [Run a Definition outside the app](https://vitehub.dev/docs/browser/server-api#run-a-definition-outside-the-app), and [Live handoff](https://vitehub.dev/docs/browser/server-api#live-handoff) for `createBrowser()`, `localBrowser()`, `cdpBrowser()`, `playwright()`, `cdp()`, and `session.handoff()`.
- [Browser capability](https://vitehub.dev/docs/browser/agent-capability) for Provider Agent `browser()` options (`runtime: "managed"` or `"external"`).
- [Cloudflare Browser Run](https://vitehub.dev/docs/browser/cloudflare-browser) and [Cloudflare deployment](https://vitehub.dev/docs/hosts/cloudflare) for the generated `wrangler.json` binding and local Wrangler choices.

## Vite plugin

`@vite-hub/browser/vite` exports `hubBrowser()`, the plugin that `vitehub({ browser })` adds. It discovers Browser Definitions, selects the driver from the Nitro preset, and writes Cloudflare Browser Provider Output for a Cloudflare build. It does not deploy the Worker or authenticate Cloudflare. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

## Contributor contracts and host invariants

- **Definition errors**: Page and locator methods throw as Playwright does, and `useBrowser(name).run()` turns a thrown error into `BROWSER_RUN_FAILED` with the error in `error.cause`. An unknown name returns `BROWSER_DEFINITION_NOT_FOUND`. In a route, `toResponse(error)` from `vite-hub/runtime` answers with the status of the error and omits the cause.
- **Request-level network checks**: `network: { access: "public", enforce: "requests" }` applies on a managed Browser Definition page, including when called through `createBrowser({ driver }).run(definition, input)`.
- **Local Chromium profile and DevTools host**: `localBrowser()` uses a temporary browser profile and removes that profile when the session closes. Use it only where the process may start Chromium: ViteHub adds no sandbox for untrusted code around the browser process. Chromium answers DevTools requests only when the host is an IP address or `localhost`.
- **Controller release and rollback**: Concurrent `control.release()` calls wait for the same cleanup. If controller cleanup fails, the session keeps controller ownership and rejects another attachment or handoff; retry `control.release()` or call `session.close()` to terminate the provider session. If the detach trace fails after cleanup succeeds, `control.release()` rejects with controller ownership already cleared.
- **Live handoff**: A handed-off session is not closed for the original caller. Treat the reference as a short-lived credential and close the claimed session when its work finishes. `policy.handoffTtl` and `session.handoff({ ttl })` must be greater than zero and no greater than 2,147,483,647 milliseconds (about 24 days, the runtime timer limit); a bare number fails with `RUNTIME_DURATION_INVALID`.

Read the [Browser guide](https://vitehub.dev/docs/browser) for configuration, actions, sessions, and live handoff.
