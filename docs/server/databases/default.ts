import { defineDatabase } from "vite-hub/database"

export default defineDatabase({
  schema: {},
  cloudflare: {
    binding: "DB",
    databaseName: "vitehub-docs",
    databaseId: "4a8731af-1899-4d41-ac8b-6870167ead95",
  },
})
