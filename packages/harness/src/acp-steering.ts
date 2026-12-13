/**
 * ACP v1 steering is an extension. Only an injection into the active
 * turn counts as delivery. An idle session must return control to the host.
 */
import type { SteeringResult } from "./index.ts"

export async function steerAcp(
  request: (method: "_session/steering", params: Record<string, unknown>) => Promise<unknown>,
  sessionId: string,
  text: string,
): Promise<SteeringResult> {
  const result = await request("_session/steering", {
    sessionId,
    prompt: [{ type: "text", text }],
    _meta: { steering: { idleBehavior: "promptRequired" } },
  })
  if (result && typeof result === "object" && "outcome" in result) {
    if (result.outcome === "injected") return "accepted"
    if (result.outcome === "promptRequired") return "unsupported"
  }
  return "unavailable"
}
