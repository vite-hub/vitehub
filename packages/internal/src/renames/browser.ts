import type { RenameRow } from "./types.ts"

export const browserRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "browser", name: "runBrowserAction", fix: "Use `useBrowser().<action>(input)`, such as `useBrowser().screenshot(url)`. It returns `[error, data]` with bytes, text, or the JSON result, not a `Response`." },
  { kind: "removed-export", module: "browser", name: "BrowserRunResult", fix: "Use `BrowserActionData` for the data of each action, or `Response` for a Browser Definition that returns one." },
  { kind: "removed-option", module: "browser/drivers/cloudflare", call: "cloudflareBrowser", name: "engine", fix: "Delete `engine`. Browser Run uses Kitesurf, and Chromium for a session that needs it: `open({ require: [\"liveHandoff\"] })`, `[\"scale\"]` or `[\"fullChromium\"]`, `idleTimeout`, or a `viewport` larger than 2560 × 1440." },
  { kind: "removed-method", module: "browser", definition: "defineBrowser", receiver: "browser", name: "run", fix: "Use `useBrowser().<action>(input)` from `vite-hub/browser`, such as `useBrowser().screenshot(url)`. It returns `[error, data]`, not a `Response`." },
  { kind: "removed-export", module: "browser/providers/cdp", name: "cdpBrowser", fix: "Import `cdpBrowser` from `vite-hub/browser/drivers/cdp`." },
  { kind: "removed-export", module: "browser/providers/cloudflare", name: "cloudflareBrowser", fix: "Import `cloudflareBrowser` from `vite-hub/browser/drivers/cloudflare`." },
  { kind: "removed-export", module: "browser/providers/local", name: "localBrowser", fix: "Import `localBrowser` from `vite-hub/browser/drivers/local`." },
  { kind: "renamed-option", module: "browser", call: "createBrowser", from: "provider", to: "driver" },
  { kind: "number-duration", module: "browser/drivers/local", call: "localBrowser", argument: 0, option: "startupTimeout", unit: "ms" },
  { kind: "number-duration", module: "browser", call: "session.handoff", argument: 0, option: "ttl", unit: "ms" },
]
