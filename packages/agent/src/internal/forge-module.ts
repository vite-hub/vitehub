import { forgeImportError } from "@vite-hub/internal/forge"

export async function loadForge(): Promise<typeof import("@vite-hub/forge")> {
  try {
    return await import("@vite-hub/forge")
  }
  catch (error) {
    throw forgeImportError(error, "A Forge Channel or the forge() Capability")
  }
}
