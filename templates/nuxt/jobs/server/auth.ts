import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"

import { isOwner } from "../shared/jobs"

export default defineAuth({
  appName: "Jobs",
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  plugins: [admin()],
  access: {
    signIn: "/login",
    pages: { "/**": "user", "/login": "guest" },
    routes: [{ route: "/api/**", authorize: ({ user }) => isOwner(user) }],
  },
})
