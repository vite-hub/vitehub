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

## Choose the driver

`browser: true` picks the driver from the host:

| Host | Driver | What to set |
| --- | --- | --- |
| Cloudflare | Browser Run | Nothing. ViteHub writes the Browser binding to `wrangler.json`. |
| Node and Docker | Local Chromium | Install Chromium. ViteHub finds it, or reads `BROWSER_EXECUTABLE_PATH`. |
| Vercel | Remote Chromium | `BROWSER_CDP_URL`, a Browserless or Browserbase WebSocket URL. |
| Dev on Node | Local Chromium | The same as Node. |
| Dev in Miniflare | Browser Run | Set `remote: true`, or use Nitro's `node-worker` runner for local Chromium. |

Netlify and Deno can use `BROWSER_CDP_URL`, but remote CDP is not tested on those hosts. The build warns if the endpoint is not set at build time.

On Node, `BROWSER_CDP_URL` wins over the local Chromium. A `ws://` or `wss://` URL is the browser WebSocket. An `http://` or `https://` URL is a Chromium with `--remote-debugging-port`. Chromium answers DevTools requests only when the host is an IP address or `localhost`. When it refuses a host name, such as `http://browser:9222` for a Chromium in another container, ViteHub resolves the name and connects to its IP address. Headless Chromium listens on `127.0.0.1` only, so that container still needs a TCP forward from its network port to the DevTools port, such as `socat`. `startBrowserSidecar()` from `@vite-hub/browser/sidecar` does this, and runs Chromium behind the ViteHub egress proxy: set `BROWSER_CDP_EGRESS=vitehub-sidecar` in the app to check each connection under `network: "public"`. Both forms need support for fresh Browser Contexts: each session opens its own context and page and removes them when it closes. Use the CDP controller to attach to a remote session. The URL can hold a token, so keep it in a secret. If the Chromium wants a bearer token in a header, set `BROWSER_CDP_TOKEN`. ViteHub sends it as `Authorization: Bearer` on the `/json/version` request and on the WebSocket.

Local Chromium checks `BROWSER_EXECUTABLE_PATH`, then the newest Chromium that `npx playwright install chromium` downloaded, then a system Chromium such as `/usr/bin/chromium`. When it finds none, the call fails with `BROWSER_CHROMIUM_NOT_FOUND` and the fix. In a Docker image, run `apt-get install -y chromium`. A root process runs Chromium without its sandbox, because Chromium refuses it as root. When the host blocks the sandbox, the call fails with `BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE`; on a trusted host, set `BROWSER_SANDBOX=false`.

Off Cloudflare, `useBrowser()` runs every action except `json` in a page session and returns the same data as Browser Run. An action accepts a URL or `{ url, timeout, viewport, userAgent, waitForSelector, screenshotOptions, elements }`. It rejects other options with `BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN` instead of ignoring them. `json()` needs the model of Browser Run and returns `BROWSER_OPERATION_UNSUPPORTED` elsewhere.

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

This example uses a fixed public URL. If a request supplies the destination, do not rely on validating only the initial URL. Set `network: "public"` (see below), and restrict browser egress at the provider or network boundary for what the driver does not check. A browser can send requests to every destination its provider can reach, and the returned page is untrusted input.

ViteHub writes the Cloudflare Browser binding and required compatibility fields to generated Provider Output. In Cloudflare dev on Node, Browser Definitions can use local Chromium. To call the hosted Browser Run service in Miniflare or local Wrangler, configure `browser: { remote: true }`. This uses a Cloudflare account and network access.

## Reuse a named operation

Use a Browser Definition when several callers need the same input and result contract. Place the file in `server/browsers/` or name it `*.browser.ts`:

```ts
// server/browsers/page-content.ts
import { defineBrowser } from "vite-hub/browser"

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, html] = await browser.content(input.url)
    if (error) throw error
    return html
  },
})
```

Run the discovered Definition by name:

```ts
import { useBrowser } from "vite-hub/browser"

const [error, html] = await useBrowser("page-content").run({
  url: "https://example.com",
})
if (error) throw error

console.log(html.includes("<h1>Example Domain</h1>")) // true
```

The generated Browser registry infers the Definition's input and result types. `useBrowser(name).run(input)` returns `[error, data]`, where `data` is the value that `run` returned. An unknown name returns `BROWSER_DEFINITION_NOT_FOUND`, and a failed Definition or provider returns `BROWSER_RUN_FAILED` with the error in `error.cause`. A build or host without a Browser driver returns `BROWSER_UNAVAILABLE`; `run()` never throws. `useBrowser()` runs one action, such as `useBrowser().screenshot(url)`, and returns `[error, data]` with bytes, text, or the JSON result. `content()` and `markdown()` return `[error, text]`, with `BROWSER_CONTENT_FAILED` for a failed request. In a Definition, pass `{ format: "markdown" }` as the second argument to `browser.content()` to get Markdown on Browser Run. Inspect `error.cause` on the server for the provider's JSON error body or the underlying Browser error. In a route, `return toResponse(error)` from `vite-hub/runtime` answers with the status of the error and omits the cause.

Keep target validation beside the route or job that accepts the URL. A reusable Definition does not make an untrusted destination safe.

## Keep one page for several interactions

Use `browser.open()` inside a Definition when one operation needs navigation, form input, or several reads from the same page:

```ts
import { defineBrowser } from "vite-hub/browser"

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    await session.page.locator("h1").waitFor()
    return await session.page.locator("h1").count()
  },
})
```

`viewport` and `userAgent` next to `run` apply to each page that `browser.open()` opens. The page also has `screenshot()`, `evaluate()`, `addInitScript()`, `addStyle()`, and `setCookies()`. Browser Run opens a Kitesurf session by default. Pass `browser.open({ require: ["scale"] })` for screenshot scale other than `1`, and `require: ["fullChromium"]` for JPEG or WebP quality `0` or pages with heavy scripts. A viewport larger than 2560 × 1440 pixels or an `idleTimeout` also opens a Chromium session.

`network: "public"` next to `run` blocks the page, each redirect, and each request to a local name or a non-public address, with the same list as `publicFetch()`. `page.goto()` throws `BROWSER_NETWORK_BLOCKED` for a blocked page or redirect. `capabilities.publicNetwork` says how the driver enforces it:

| Driver | `publicNetwork` | Enforcement |
| --- | --- | --- |
| `localBrowser()` (Node, Docker, dev) | `connections` | Chromium starts behind an egress proxy on `127.0.0.1`. The proxy resolves each host, checks each address, and connects to the checked address, for HTTP, HTTPS, and WebSockets. This covers DNS rebinding, workers, service workers, and new windows. Chromium resolves no names itself, and WebRTC over UDP and QUIC are off. |
| `cdpBrowser({ egress: "vitehub-sidecar" })` (a Chromium from `startBrowserSidecar()`) | `connections` | The sidecar Chromium uses the same egress proxy as `localBrowser()`. The session first asks `GET /vitehub/sidecar` to confirm it. A CDP client can open a Browser Context with its own proxy, so set a token. A blocked connection is a network error in the page. |
| `cdpBrowser()` (Vercel, other containers, browser services) | `requests` | Request URLs only, in the page, its frames, its workers, and the windows that it opens. A service worker never starts. ViteHub did not start the browser, so it misses DNS rebinding and WebSockets. |
| `cloudflareBrowser()` | `requests` | Request URLs only, with no DNS check, in Chromium, because Kitesurf cannot intercept requests. The browser runs on the network of Cloudflare, so it cannot reach the private network of your servers. |

`network: "public"` requires `connections`: `browser.open()` returns `BROWSER_OPERATION_UNSUPPORTED` on a driver without it, and a Cloudflare, Vercel, Deno, or Netlify build fails with `BROWSER_NETWORK_ENFORCE_UNAVAILABLE`. `network: { access: "public", enforce: "requests" }` also accepts request checks. Set it only when the browser has no route to your private network. `createBrowser().open({ network: "public" })` requires a driver with `connections`. Request checks are only available on a managed Browser Definition page, including with `createBrowser().run()`. `browser.content()` returns `BROWSER_OPERATION_UNSUPPORTED` with the policy, and `useBrowser()` actions have no policy. See the docs page "Browser limits and errors".

`extensions: { paths, required }` next to `run` loads unpacked extensions in local Chromium or Chrome for Testing. Do not use commas in extension paths. If the driver cannot confirm that all requested extensions loaded, `browser.open()` returns `BROWSER_OPERATION_UNSUPPORTED`. With `required: false`, the local driver can open without them, and `session.inspect().features.extensions` is `false`. A build for an unsupported host warns when it finds `extensions` directly in the Definition object.

ViteHub releases the controller and closes Definition-owned sessions after `run` succeeds or fails. `browser.open()` and `browser.content()` return `[error, data]`. Page and locator methods throw, as Playwright does, and `run` turns a thrown error into `BROWSER_RUN_FAILED`. Call `session.close()` when the operation can release the session sooner.

Kitesurf sessions use the Browser binding and do not support live handoff. `browser.open({ require: ["liveHandoff"] })` opens a persistent Cloudflare Chromium session. `useBrowser().capabilities` and `npx vitehub inspect capabilities browser` show what each driver can do, with a reason for each `false`. An action or `open()` requirement that the driver cannot give returns or throws `BROWSER_OPERATION_UNSUPPORTED`. That path requires the optional `@cloudflare/playwright` and `playwright-core` peers. The `playwright()` controller uses Cloudflare's adapter in Workers. Builds with the `workerd` export condition exclude the Node Playwright loader. The built-in Playwright CDP adapter requires Node.js.

Browser sessions can observe authenticated pages, cookies, network responses, screenshots, and rendered private UI. Do not log provider session ids, CDP endpoints, authorization headers, cookies, or handoff references. Apply the application's access, retention, and deletion rules to screenshots and downloads.

## Vite plugin

`@vite-hub/browser/vite` exports `hubBrowser()`, the plugin that `vitehub({ browser })` adds. It discovers Browser Definitions, selects the driver from the Nitro preset, and writes Cloudflare Browser Provider Output for a Cloudflare build. It does not deploy the Worker or authenticate Cloudflare. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

## Manage a local Chromium process

`createBrowser()` is the low-level interface for a caller that owns driver selection, controller attachment, and cleanup. The local driver starts the supplied Chromium executable on the current trusted Node host.

```bash
pnpm add @vite-hub/browser playwright-core
```

```ts
import { createBrowser } from "@vite-hub/browser"
import { playwright } from "@vite-hub/browser/controllers/playwright"
import { localBrowser } from "@vite-hub/browser/drivers/local"

const browser = createBrowser({
  driver: localBrowser({ executablePath: "/usr/bin/chromium" }),
})
const [openError, session] = await browser.open()
if (openError) throw openError

try {
  const [attachError, control] = await session.attach(playwright())
  if (attachError) throw attachError

  try {
    await control.client.page.goto("https://example.com")
    console.log(await control.client.page.title()) // Example Domain
  } finally {
    await control.release()
  }
} finally {
  await session.close()
}
```

Set `executablePath` to an installed Chromium-compatible browser, or remove it to find one as Browser Definitions do. The path above is a Linux example. `sandbox: false` runs Chromium without its sandbox. Use `cdpBrowser({ url })` from `@vite-hub/browser/drivers/cdp` for a remote Chromium. `playwright-core` supplies the controller but does not download a browser. The local driver refuses `idleTimeout`, from `open()` or `policy`, with `BROWSER_OPERATION_UNSUPPORTED`, because nothing closes an idle local Chromium. Close the session yourself.

If reading the controller client or attachment tracing fails, ViteHub releases the attached controller before `session.attach()` returns the error. If that release also fails, the session keeps controller ownership and returns an error for another attachment or handoff. Call `session.close()` to retry failed rollback cleanup before terminating the provider session. Closure waits for pending controller rollback cleanup before terminating the provider; if it fails again, closure rejects and can be retried. Detach tracing does not delay provider termination after controller cleanup succeeds.

Concurrent `control.release()` calls wait for the same cleanup. If controller cleanup fails, the session keeps controller ownership and rejects another attachment or handoff. Retry `control.release()` or call `session.close()` to terminate the provider session. If the detach trace fails after cleanup succeeds, `control.release()` rejects with controller ownership already cleared.

Use this adapter only when the process is allowed to start Chromium and isolate it according to the host's threat model. It uses a temporary browser profile and removes that profile when the session closes. ViteHub does not provide an untrusted-code sandbox around the browser process.

To run a Browser Definition outside the built app, for example in `node --test`, call `createBrowser({ driver }).run(definition, input)`. `browser.open()` and `browser.content()` in the Definition use that driver. It returns `[error, result]`, and a throw from `run` becomes `BROWSER_RUN_FAILED` with the thrown value as `cause`. Only CDP drivers (`localBrowser()` and `cdpBrowser()`) can run a Definition.

Low-level Cloudflare sessions can also transfer an exact provider session through an audience-bound live handoff reference. Open the session with `require: ["liveHandoff"]`. The receiver must claim the reference through the same `createBrowser()` client that created the session; references do not cross clients or processes. A handed-off session is not closed for the original caller. Treat the reference as a short-lived credential and close the claimed session when its work finishes.

Handoff references expire after 60 seconds by default. Set `policy.handoffTtl` or pass `ttl` to `session.handoff()` to change this duration, as a string such as `"30s"`. The value must be greater than zero and no greater than 2,147,483,647 milliseconds, about 24 days, the runtime timer limit. A bare number fails with `RUNTIME_DURATION_INVALID`.

## Production checks

- Keep Browser calls in trusted server code. For Provider Agent browser work, add the `browser()` Capability. With the default command, it installs and validates a pinned `agent-browser` CLI and Chromium runtime when the Driver does not set `launch`. A Driver with `launch` uses the external runtime and skips local browser installation. Allow installation downloads and a writable runtime cache on the Agent host when the managed runtime is selected.
- Use `browser({ runtime: "external" })` when you provision the CLI and browser yourself. An unset runtime also selects external mode when the Driver has `launch`, and a custom `command` selects external mode by default. Use `browser({ runtime: "managed" })` only when the Driver does not launch work elsewhere. The Capability supplies workspace instructions for the Agent's existing shell; it does not narrow shell authority or expose this Browser primitive.
- Inspect the generated Cloudflare `wrangler.json` before deployment. It is Provider Output, not an application import or a file to edit by hand.
- On Node, check that the server image has Chromium. On Vercel, check that `BROWSER_CDP_URL` is set for the environment.
- Test the deployed Worker when the result depends on Browser Run bindings. A successful package build proves imports and generated output, not provider availability.
- Handle `BROWSER_*` failures at the route, Queue, or Workflow that can retry, reject input, or report the failure.

Read the [Browser guide](https://vitehub.dev/docs/browser) for configuration, actions, sessions, and live handoff. See [Cloudflare deployment](https://vitehub.dev/docs/frameworks-hosts/cloudflare) for the generated binding and local Wrangler choices.
