import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"

const isOwner = ({ user }: { user: { id: string, role?: unknown } }) => typeof user.role === "string" && user.role.split(",").includes("admin")

export default defineAuth({
  appName: "Agent",
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  plugins: [admin()],
  access: {
    signIn: "/login",
    afterSignIn: "/",
    pages: { "/**": "user", "/login": "guest" },
    routes: [
      { route: "/api/**", authorize: isOwner },
      { route: "/_vitehub/connections/**", authorize: isOwner },
    ],
  },
})
