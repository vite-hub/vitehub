import { rejectForgeImport } from "@vite-hub/channels/server/internal"

export function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  return import("@vite-hub/forge").catch(rejectForgeImport)
}
