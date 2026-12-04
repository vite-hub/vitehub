import { defineDatabase } from "vite-hub/database"

export default defineDatabase({
  name: "users",
  cloudflare: {
    binding: "DB_USERS",
    databaseId: "cd649277-011f-48ee-981d-cbba214bffc4",
    databaseName: "vitehub-docs-demo-users",
  },
  schema: {},
})
