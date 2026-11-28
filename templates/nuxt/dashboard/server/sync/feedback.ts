import { defineSync } from "vite-hub/sync"
import { feedback } from "../databases/default"

export default defineSync({
  table: feedback,
  where: ({ user }) => user ? {} : false,
  write: ({ user, op }) => Boolean(user) && op === "update",
})
