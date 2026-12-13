import { defineMcpTool } from "vite-hub/mcp"
import { feedbackStats } from "../../utils/stats"

export default defineMcpTool({
  title: "Feedback stats",
  description: "Count the feedback by status, the open feedback by topic, and the customers.",
  annotations: { title: "Feedback stats", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: () => feedbackStats(),
})
