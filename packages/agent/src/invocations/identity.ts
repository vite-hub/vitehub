import { journalDiagnostics } from "../journal-diagnostics.ts"

export async function boundedIdentity(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return `sha256_${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function invocationIdentity(runId: string, agentName?: string): string {
  return JSON.stringify([agentName ?? null, runId])
}

export function assertInvocationId(id: string): void {
  if (typeof id !== "string" || !id.trim()) {
    throw journalDiagnostics.AGENT_R0622({ message: "[vitehub] Agent Invocations require a non-empty invocation id." })
  }
}

export async function agentInvocationId(runId: string, agentName?: string): Promise<string> {
  assertInvocationId(runId)
  return await boundedIdentity(invocationIdentity(runId, agentName))
}
