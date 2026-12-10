/*
 * Loads the optional Forge peer from Agent's own dependency context on demand.
 */
import { rejectForgeImport } from "@vite-hub/channels/server/internal"

export function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  return import("@vite-hub/forge").catch(rejectForgeImport)
}
