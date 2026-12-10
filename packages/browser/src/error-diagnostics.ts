import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const browserErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/browser/diagnostics",
  codes: {
    BROWSER_ATTACH_TIMEOUT: {
      why: ({ timeoutMs }: { timeoutMs: number }) => `The browser did not accept a Chrome DevTools Protocol connection within ${timeoutMs / 1000} seconds.`,
      fix: "In local `wrangler dev`, set `browser: { remote: true }` to use hosted Browser Run for untrusted pages. If Wrangler prints `Chrome failed to start` and `No usable sandbox!`, retrying does not fix the sandbox failure. Only for trusted test pages in a trusted local setup, run `CI=1 wrangler dev`. This disables Chrome's sandbox. If Wrangler only prints `Downloading browser...`, retry after `downloaded browser`. On a deployed Worker, check that your account has a free Browser Run session.",
    },
    BROWSER_B0001: { ...dynamicError, fix: "Set `browser: { binding }` in `vitehub()` to letters, digits, and `_` that do not start with a digit, such as `\"BROWSER\"`, or remove `binding`." },
    BROWSER_B0002: { ...dynamicError, fix: "Remove `engine`. Browser Run uses Kitesurf, and Chromium for a session that needs it: open it with `open({ require: [\"liveHandoff\"] })`, `require: [\"scale\"]`, `require: [\"fullChromium\"]`, `idleTimeout`, or a `viewport` larger than 2560 × 1440." },
    BROWSER_BINDING_MISSING: {
      why: ({ binding }: { binding: string }) => `This runtime has no Browser Run binding named ${JSON.stringify(binding)}.`,
      fix: "When `vite dev` or `nuxt dev` runs on Node.js, there is no native Browser Run binding. Use your app's build command, then run `wrangler dev` from the app root to preview the Worker locally, or deploy it. In a Worker, check that the Wrangler config has the `browser` binding that `vitehub()` writes.",
    },
    BROWSER_CDP_EGRESS_INVALID: {
      why: "`BROWSER_CDP_EGRESS` must be `vitehub-sidecar` or unset.",
      fix: "Set `BROWSER_CDP_EGRESS=vitehub-sidecar` when `BROWSER_CDP_URL` is a ViteHub Browser sidecar. Remove it for another Chromium.",
    },
    BROWSER_CDP_TOKEN_INVALID: {
      why: "The CDP token cannot be sent in an Authorization header.",
      fix: "Set `BROWSER_CDP_TOKEN` or the `token` option of `cdpBrowser()` to the bearer token from your Chromium provider, with no line breaks.",
    },
    BROWSER_CDP_URL_INVALID: {
      why: "The CDP URL of the remote Chromium must use the `ws`, `wss`, `http`, or `https` protocol.",
      fix: "Set `BROWSER_CDP_URL` or the `url` option of `cdpBrowser()` to a browser WebSocket or a DevTools HTTP endpoint.",
    },
    BROWSER_CDP_URL_REQUIRED: {
      why: "The Browser driver needs a remote Chromium, but `BROWSER_CDP_URL` is not set.",
      fix: "Set `BROWSER_CDP_URL` to a DevTools HTTP endpoint or a browser WebSocket, such as a Browserless or Browserbase URL.",
    },
    BROWSER_CHROMIUM_NOT_FOUND: {
      ...dynamicError,
      fix: "Install Chromium on the host, set `BROWSER_EXECUTABLE_PATH` to the Chromium binary, or set `BROWSER_CDP_URL` to a remote Chromium.",
    },
    BROWSER_CHROMIUM_SANDBOX_UNAVAILABLE: {
      why: "Chromium found no usable sandbox on this host, so it cannot start with its process isolation on.",
      fix: "Allow unprivileged user namespaces for Chromium. On a trusted host, you can instead set `BROWSER_SANDBOX=false` or `localBrowser({ sandbox: false })`.",
    },
    BROWSER_DEFINITION_INVALID: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Pass one object to `defineBrowser()`, such as `defineBrowser({ viewport: { width: 1280, height: 800 }, run: async (input, { browser }) => { ... } })`. Put `viewport` and `userAgent` in the same object.",
    },
    BROWSER_EXTENSIONS_INVALID: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Pass `extensions: { paths: [\"./extensions/my-extension\"] }`. Each path is a folder with the `manifest.json` of an unpacked extension, absolute or relative to the working directory. `required` is a boolean.",
    },
    BROWSER_GOTO_OPTIONS_INVALID: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Set `waitUntil` of `page.goto()` to `\"load\"` or `\"networkidle\"`, or remove it to wait for the load event.",
    },
    BROWSER_MINIFLARE_REQUIRES_REMOTE: {
      why: "Nitro runs Browser in Miniflare, which cannot start a local Chromium process.",
      fix: "Set `browser: { remote: true }` in vitehub() or `hubBrowser({ remote: true })` to use Browser Run, or set Nitro `devServer.runner` to `node-worker` for local Chromium.",
    },
    BROWSER_NETWORK_BLOCKED: {
      why: ({ reason, url }: { reason: string, url: string }) => `The Browser Definition sets \`network: "public"\`, so the page did not load ${url}: ${reason}.`,
      fix: "If the URL comes from a user or a web page, skip it or tell the user that the address is not public. To open a page on a private network on purpose, use a Browser Definition without `network: \"public\"` for URLs that your code controls.",
    },
    BROWSER_NETWORK_ENFORCE_UNAVAILABLE: {
      why: ({ definition, driver, file }: { definition: string, driver: string, file: string }) => `Browser Definition "${definition}" (${file}) sets \`network: "public"\`, which needs a check of each connection, but the "${driver}" driver of this build checks request URLs only.`,
      fix: "Build for a Node or Docker host, where `localBrowser()` checks each connection. If the browser has no route to your private network, accept checks of request URLs only with `network: { access: \"public\", enforce: \"requests\" }`.",
    },
    BROWSER_NETWORK_UNSUPPORTED: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Use a Chromium session and a page whose child targets support request interception. Do not pass a CDP client that connects to Kitesurf.",
    },
    BROWSER_PAGE_CRASHED: {
      why: ({ engine, reason }: { engine: "chromium" | "kitesurf", reason?: string }) => `${engine === "kitesurf" ? "Kitesurf" : "The browser"} stopped the page${reason ? ` (${reason})` : ""}, so the Browser Session cannot run more page steps.`,
      fix: "Kitesurf cannot run some pages, such as pages with heavy scripts. Open the session with `browser.open({ require: [\"fullChromium\"] })` to use Chromium on Browser Run. On Chromium, open the page again in a new Browser Session.",
    },
    BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN: {
      ...dynamicError,
      fix: "Off Cloudflare, pass a URL or `{ url, timeout, viewport, userAgent, waitForSelector, screenshotOptions, elements }`. For other steps, open a session with `browser.open()`. Other Browser Run options need `host: \"cloudflare\"`.",
    },
    BROWSER_R0001: { ...dynamicError, fix: "Pass a non-empty `audience` string to `session.handoff()` and to `claim()`, and use the same value on both sides." },
    BROWSER_R0002: { ...dynamicError, fix: "Pass `mode: \"live\"` to `session.handoff()`, for example `session.handoff({ mode: \"live\", audience: \"worker\" })`." },
    BROWSER_R0003: { ...dynamicError, fix: "Set `ttl` of `session.handoff()` or `policy.handoffTtl` to a duration from `\"1ms\"` to `\"24d\"`, such as `\"30s\"`, or remove it to use `\"1m\"`." },
    BROWSER_R0004: { ...dynamicError, fix: "Pass a driver to `createBrowser()`, for example `createBrowser({ driver: localBrowser({ executablePath: \"/usr/bin/chromium\" }) })`." },
    BROWSER_R0005: { ...dynamicError, fix: "Check that the host can open a TCP port on `127.0.0.1` for the local Chromium, then open the session again." },
    BROWSER_R0006: { ...dynamicError, fix: "Run the `executablePath` binary by hand to see why Chromium stops. Check that the host has the libraries that Chromium needs, or raise `startupTimeout` of `localBrowser()`." },
    BROWSER_R0007: { ...dynamicError, fix: "Pass the path of an installed Chromium to `localBrowser({ executablePath })`, for example `\"/usr/bin/chromium\"`, or remove `executablePath` to find one." },
    BROWSER_R0008: { ...dynamicError, fix: "Set `startupTimeout` of `localBrowser()` to a duration from `\"1ms\"` to `\"24d\"`, such as `\"30s\"`, or remove it to use `\"15s\"`." },
    BROWSER_R0009: { ...dynamicError, fix: "Default-export `defineBrowser()` from the Browser Definition file that the message names, in `server/browsers/` or a `*.browser.ts` file." },
    BROWSER_R0011: { ...dynamicError, fix: "In Workers, connect through a Cloudflare Browser binding. Run CDP providers, such as `localBrowser()`, on a Node.js host." },
    BROWSER_SCREENSHOT_OPTIONS_INVALID: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Set `type` to `\"png\"`, `\"jpeg\"`, or `\"webp\"`. Set `quality` to an integer from 0 to 100 for JPEG and WebP only, and `scale` to a number greater than 0. On Kitesurf, use quality from 1 to 100 and omit `scale` or set it to `1`.",
    },
    BROWSER_SIDECAR_TOKEN_REQUIRED: {
      why: ({ host }: { host: string }) => `The Browser sidecar listens on ${host} without a token, so any client on the network could control its Chromium.`,
      fix: "Pass a long random `token` to `startBrowserSidecar()`, and set the same value as `BROWSER_CDP_TOKEN` in the app. Only a sidecar on a loopback address, such as `127.0.0.1`, can run without a token.",
    },
    BROWSER_SIDECAR_UNAVAILABLE: {
      why: ({ reason, url }: { reason: string, url: string }) => `The browser at ${url} did not confirm that it is a ViteHub Browser sidecar (${reason}), so ViteHub cannot check its connections under \`network: "public"\`.`,
      fix: "Start the browser with `startBrowserSidecar()` from `vite-hub/browser/sidecar`, set the same token on the sidecar and in the app, and check that the sidecar runs. For a Chromium that is not a sidecar, remove `egress` from `cdpBrowser()` or `BROWSER_CDP_EGRESS`.",
    },
  },
})
