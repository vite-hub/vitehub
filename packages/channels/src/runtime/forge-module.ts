import { forgeImportError } from "@vite-hub/internal/forge"

/**
 * Loads the optional Forge peer only when a Forge Channel needs it.
 */
export async function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  try {
    return await import("@vite-hub/forge")
  }
  catch (error) {
    throw forgeImportError(error, "A Forge Channel")
  }
}
