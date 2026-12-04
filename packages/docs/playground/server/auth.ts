import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { cmsAccess } from "vite-hub/cms/access"

export default defineAuth(() => {
  const github = process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
    ? { clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET }
    : undefined
  return {
    appName: "Lumen docs",
    database: authDatabase("users"),
    emailAndPassword: { enabled: true },
    socialProviders: github ? { github } : {},
    account: { accountLinking: { trustedProviders: ["github"] } },
    plugins: [admin(cmsAccess)],
  }
})
