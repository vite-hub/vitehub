import { encodeNameHex } from "@vite-hub/internal/integrations/hex"

const netlifyQueueEventPrefix = "vitehub-queue--"

/** The Async Workloads event name of a Queue Definition. */
export function getNetlifyQueueEventName(name: string): string {
  return `${netlifyQueueEventPrefix}${encodeNameHex(name)}`
}
