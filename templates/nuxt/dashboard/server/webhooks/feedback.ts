import { defineWebhook } from "vite-hub/webhooks"

export default defineWebhook({ url: "FEEDBACK_WEBHOOK_URL", secret: "FEEDBACK_WEBHOOK_SECRET" })
