import { defineDatabase } from "vite-hub/database"

export default defineDatabase({ name: "auth", cloudflare: { databaseName: "dashboard-auth" }, schema: {} })
