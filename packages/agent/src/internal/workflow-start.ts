export function isAmbiguousAgentWorkflowStartFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  try {
    if (!("code" in error) || !("data" in error)) return false
    // `startWorkflow()` returns WORKFLOW_PROVIDER_OPERATION_FAILED with the provider details in `data`.
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    const details = (error as { data?: unknown }).data
    return (
      (error as { code?: unknown }).code === "WORKFLOW_PROVIDER_OPERATION_FAILED" &&
      Boolean(
        details &&
        typeof details === "object" &&
        (details as { acknowledgement?: unknown }).acknowledgement === "unknown" &&
        (((details as { provider?: unknown }).provider === "cloudflare" &&
          (details as { operation?: unknown }).operation === "create") ||
          ((details as { provider?: unknown }).provider === "openworkflow" &&
            (details as { operation?: unknown }).operation === "run")),
      )
    )
  }
  catch {
    return false
  }
}
