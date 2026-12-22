import { defineOperation } from "vite-hub/operations"
import { z } from "zod"

export default defineOperation({
  description: "Run the local headline Agent and save its suggestion for review in Console.",
  section: "content",
  kind: "write",
  input: z.object({ id: z.string().min(1), title: z.string().trim().min(1) }),
  output: z.string(),
  cli: { positional: ["id", "title"], format: result => `${result}\n` },
  report: result => result,
  exclude: { mcp: "The headline Agent runs only from the local CLI on a development server." },
  async run({ id, title }, { app: { development, surface, access } }) {
    if (!development || surface !== "cli" || (access.mode !== "open" && access.mode !== "local")) {
      throw new Error("Run the headline Agent from the local CLI on your development server.")
    }
    const { draftHeadline } = await import("../../lib/headline")
    await draftHeadline(id, title)
    return `Headline Agent saved “${title}” as a draft. Review it in /admin.`
  },
})
