import type { RenameRow } from "./types.ts"

export const browserRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "browser", name: "runBrowserAction", fix: "Use `useBrowser().<action>(input)`, such as `useBrowser().screenshot(url)`. It returns `[error, data]` with bytes, text, or the JSON result, not a `Response`." },
  { kind: "removed-export", module: "browser", name: "BrowserRunResult", fix: "Use `BrowserActionData` for the data of each action, or `Response` for a Browser Definition that returns one." },
  { kind: "removed-option", module: "browser/providers/cloudflare", call: "cloudflareBrowser", name: "engine", fix: "Delete `engine`. Browser Run uses Kitesurf, and Chromium for a session that needs it: `open({ require: [\"liveHandoff\"] })`, `[\"scale\"]` or `[\"fullChromium\"]`, `idleTimeoutMs`, or a `viewport` larger than 2560 × 1440." },
  { kind: "removed-method", module: "browser", receiver: "browser", name: "run", fix: "Use `useBrowser().<action>(input)` from `vite-hub/browser`, such as `useBrowser().screenshot(url)`. It returns `[error, data]`, not a `Response`." },
]
