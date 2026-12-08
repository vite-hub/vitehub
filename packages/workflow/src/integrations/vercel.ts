import { encodeNameHex } from "@vite-hub/internal/integrations/hex"

export function getVercelWorkflowName(name: string): string {
  return `workflow--${encodeNameHex(name)}`
}

/** The hook token that receives the events of a run. `sendEvent(id, event)` resumes this token. */
export function vercelEventToken(runId: string): string {
  return `vitehub:event:${runId}`
}
