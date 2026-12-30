import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

/** Console section for the orders of `server/payments.ts`. It lists the result of `payments.list`. */
export const paymentsConsoleSection: ViteHubConsoleOperationSection = {
  description: "Read the orders that payers opened, paid, and received.",
  icon: "i-vitehub-payments",
  id: "payments",
  label: "Payments",
  view: {
    columns: [
      { key: "order", label: "Order" },
      { key: "status", label: "Status", format: "status", tones: { failed: "error", fulfilled: "success", open: "info", paid: "warning", refunded: "neutral" } },
      { key: "amount", label: "Amount", secondary: "paidAmount" },
      { key: "currency", label: "Currency" },
      { key: "attempts", label: "onPaid runs" },
      { key: "updatedAt", label: "Updated", format: "datetime" },
    ],
    filters: [
      { id: "paid", input: { status: "paid" }, label: "Waiting for onPaid" },
      { id: "fulfilled", input: { status: "fulfilled" }, label: "Fulfilled" },
      { id: "open", input: { status: "open" }, label: "Open" },
      { id: "all", input: {}, label: "All" },
    ],
    kind: "operation-view",
    notice: "Amounts are in the smallest currency unit. Run `onPaid` again for a paid order with `vitehub payments retry <order>` or the payments.retry MCP tool.",
    operation: "payments.list",
  },
}
