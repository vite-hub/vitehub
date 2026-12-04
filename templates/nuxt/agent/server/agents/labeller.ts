import { defineAgent } from "vite-hub/agent"
import { labeller } from "vite-hub/presets/labeller"

export default defineAgent({
  extends: labeller,
  options: {
    labels: {
      Customers: { description: "Questions, feedback and bug reports from customers" },
      Receipts: { description: "Purchases, invoices and billing" },
      Newsletters: { description: "Mailing lists and product updates" },
    },
    rules: {
      receipts: { subject: ["invoice", "receipt"], label: "Receipts" },
    },
  },
})
