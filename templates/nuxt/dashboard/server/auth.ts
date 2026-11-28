import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { mcpOAuth } from "vite-hub/auth/mcp"

export default defineAuth(({ requestOrigin }) => ({
  appName: "Dashboard",
  baseURL: requestOrigin,
  database: authDatabase("auth"),
  emailAndPassword: { enabled: true },
  plugins: [...mcpOAuth({ resource: `${requestOrigin}/mcp`, loginPage: "/login" })],
  access: {
    signIn: "/login",
    afterSignIn: "/dashboard",
    pages: { "/dashboard/**": "user", "/login": "guest" },
    routes: ["/api/dashboard/**"],
  },
}))
