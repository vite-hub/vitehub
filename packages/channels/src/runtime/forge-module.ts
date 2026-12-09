import { forgeImportError } from "@vite-hub/internal/forge"

/**
 * Load the optional Forge peer from its caller's package, without exposing
 * the peer's types in Channels' declarations.
 */
export async function loadForge<TModule>(importForge: () => Promise<TModule>): Promise<TModule> {
  try {
    return await importForge()
  }
  catch (error) {
    throw forgeImportError(error, "A Forge Channel or the forge() Capability")
  }
}
