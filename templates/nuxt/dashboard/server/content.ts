import { cms } from "vite-hub/cms"
import { contentSource, defineContent } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import { glob } from "vite-hub/source"
import { z } from "zod"
import { isTeamMember } from "../shared/team"

export default defineContent({
  extends: cms,
  sources: {
    help: contentSource(glob({ cwd: "content/help", include: "**/*.md" }), { prefix: "/help" }),
  },
  collections: {
    posts: documents({
      path: "posts/**/*.md",
      fields: { title: z.string().min(1), description: z.string().default(""), date: z.string() },
    }),
  },
  authorize: ({ user, action }) => action === "read" || isTeamMember(user),
})
