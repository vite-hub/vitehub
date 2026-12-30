import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

/** Console section for the usage of each `per` meter. It lists the result of `quotas.list`. */
export const quotasConsoleSection: ViteHubConsoleOperationSection = {
  description: "See which users use the most of each plan limit in the current window.",
  icon: "i-vitehub-quotas",
  id: "quotas",
  label: "Quotas",
  view: {
    columns: [
      { key: "subject", label: "Subject" },
      { key: "meter", label: "Meter" },
      { key: "window", label: "Window" },
      { key: "used", label: "Used" },
    ],
    kind: "operation-view",
    notice: "`server/quotas.ts` defines the meters and plans. Read one subject with `vitehub quotas read <subject>`, or set a meter to 0 with `vitehub quotas reset <subject> <meter>`.",
    operation: "quotas.list",
  },
}
