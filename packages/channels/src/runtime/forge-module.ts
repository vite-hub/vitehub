import { forgeImportError } from "@vite-hub/internal/forge"

/**
 * `@vite-hub/forge`, an optional peer. Forge Channels and the `forge()` Capability of `vite-hub/agent` load it on their
 * first Forge request, so an app without a Forge does not need it.
 */
export async function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  try {
    return await import("@vite-hub/forge")
  }
  catch (error) {
    throw forgeImportError(error, "A Forge Channel or the forge() Capability")
  }
}
