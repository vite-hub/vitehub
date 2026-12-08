import { defineContent } from "vite-hub/content"
import { docsCollection } from "vite-hub/docs"

export default defineContent({
  collections: { docs: docsCollection() },
  authorize: () => import.meta.dev,
})
