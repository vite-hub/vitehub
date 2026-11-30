import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { mcpOAuth } from "vite-hub/auth/mcp"
import { resolvePublicUrl } from "vite-hub/runtime"
import { isTeamMember } from "../shared/team"

export default defineAuth(({ requestOrigin }) => {
  const origin = resolvePublicUrl({ request: { url: requestOrigin } }) ?? requestOrigin
  return {
    appName: "Dashboard",
    baseURL: origin,
    database: authDatabase(),
    emailAndPassword: { enabled: true },
    plugins: [admin(), ...mcpOAuth({ resource: `${origin}/mcp`, loginPage: "/login", consentPage: "/mcp-consent" })],
    access: {
      signIn: "/login",
      afterSignIn: "/dashboard",
      pages: { "/dashboard/**": "user", "/team-access": "user" },
      routes: [{ route: "/api/**", authorize: ({ user }) => isTeamMember(user) }],
      public: ["/api/blog/**", "/api/help/**", "/api/stats"],
    },
  }
})
