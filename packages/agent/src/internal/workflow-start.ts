export function isAmbiguousAgentWorkflowStartFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  try {
    if (!("code" in error) || !("data" in error) || error.code !== "WORKFLOW_PROVIDER_OPERATION_FAILED") return false
    const details = error.data
    if (!details || typeof details !== "object" || !("acknowledgement" in details) || details.acknowledgement !== "unknown") return false
    if (!("provider" in details) || !("operation" in details)) return false
    return (details.provider === "cloudflare" && details.operation === "create") || (details.provider === "openworkflow" && details.operation === "run")
  }
  catch {
    return false
  }
}
