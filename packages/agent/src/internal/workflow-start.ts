export function isAmbiguousAgentWorkflowStartFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  try {
    if (!("code" in error) || !("data" in error)) return false
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    const details = (error as { data?: unknown }).data
    return (
      (error as { code?: unknown }).code === "WORKFLOW_PROVIDER_OPERATION_FAILED" &&
      Boolean(
        details &&
        typeof details === "object" &&
        (details as { acknowledgement?: unknown }).acknowledgement === "unknown" &&
        (((details as { driver?: unknown }).driver === "cloudflare" &&
          (details as { operation?: unknown }).operation === "create") ||
          ((details as { driver?: unknown }).driver === "openworkflow" &&
            (details as { operation?: unknown }).operation === "run")),
      )
    )
  }
  catch {
    return false
  }
}
