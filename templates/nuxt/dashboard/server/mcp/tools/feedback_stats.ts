import { defineMcpTool } from "vite-hub/mcp"
import { feedbackStats } from "../../utils/stats"

export default defineMcpTool({
  description: "Count the feedback by status, the open feedback by topic, and the customers.",
  annotations: { readOnlyHint: true },
  handler: () => feedbackStats(),
})
