import { forgeImportError } from "@vite-hub/internal/forge"

/** Use as a direct catch handler so the bundler knows that Forge is optional. */
export function rejectForgeImport(error: unknown): never {
  throw forgeImportError(error, "A Forge Channel or the forge() Capability")
}

export function rejectForgeChannelImport(error: unknown): never {
  throw forgeImportError(error, "A Forge Channel")
}
