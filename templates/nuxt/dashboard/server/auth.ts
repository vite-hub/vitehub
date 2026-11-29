import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { mcpOAuth } from "vite-hub/auth/mcp"
import { isTeamMember } from "../shared/team"

export default defineAuth(({ requestOrigin }) => ({
  appName: "Dashboard",
  baseURL: requestOrigin,
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  plugins: [admin(), ...mcpOAuth({ resource: `${requestOrigin}/mcp`, loginPage: "/login", consentPage: "/mcp-consent" })],
  access: {
    signIn: "/login",
    afterSignIn: "/dashboard",
    pages: { "/dashboard/**": "user", "/team-access": "user" },
    routes: [{ route: "/api/**", authorize: ({ user }) => isTeamMember(user) }],
    public: ["/api/blog/**", "/api/help/**", "/api/stats"],
  },
}))
