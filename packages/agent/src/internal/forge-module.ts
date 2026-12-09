import { loadForge as loadOptionalForge } from "@vite-hub/channels/server/internal"

export function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  return loadOptionalForge(() => import("@vite-hub/forge"))
}
