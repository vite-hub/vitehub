import { browserErrorDiagnostics } from "../error-diagnostics.ts"

import type { BrowserDriver } from "../types.ts"
import type { CDPBrowserConnection } from "./connections.ts"

export function localBrowser(): BrowserDriver<CDPBrowserConnection> {
  throw browserErrorDiagnostics.BROWSER_R0011({ message: "[vitehub:browser] Workers cannot start a local Chromium. Use a Cloudflare Browser binding in Workers." })
}
