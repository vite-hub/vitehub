import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
export default defineAuth({ database: authDatabase(), emailAndPassword: { enabled: true }, user: { additionalFields: { language: { type: "string", required: false } } } })
