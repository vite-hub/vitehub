import { defineWorkspace } from "vite-hub/workspace"

import docs from "../sources/docs"

export default defineWorkspace({
  sources: { docs },
  rules: { "docs/**": { write: false } },
})
