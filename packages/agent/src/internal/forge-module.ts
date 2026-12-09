/*
 * Loads the optional Forge peer from Agent on demand. Channels does not own
 * Agent's peer import or its diagnostic context.
 */
import { loadForge as loadOptionalForge } from "@vite-hub/channels/server/internal"

export function loadForge() {
  return loadOptionalForge(() => import("@vite-hub/forge"), "A Forge Channel or the forge() Capability")
}
