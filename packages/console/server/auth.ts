import { passkey } from "@better-auth/passkey"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { mcpOAuth } from "vite-hub/auth/mcp"
import { useDatabase } from "vite-hub/database"

import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"

import { adoptGitHubEmail, bindGitHubInvitations, passkeySignUp, sessionTeam } from "../src/accounts.ts"
import { consoleCliDeviceFlow, consoleDeviceDisabledPaths } from "../src/device.ts"
import { consoleOrganization } from "../src/invitation-apps.ts"
import { keepInvitationEmailPrivate } from "../src/invitation-privacy.ts"
import { keepConsoleSignInMethod } from "../src/sign-in-methods.ts"
import { refuseConsoleTeamWrites } from "../src/team-writes.ts"

export default defineAuth(({ env, requestOrigin }) => ({
  appName: "ViteHub Console",
  database: authDatabase(),
  socialProviders: env.auth.github.clientId && env.auth.github.clientSecret
    ? { github: { clientId: env.auth.github.clientId, clientSecret: env.auth.github.clientSecret.unseal() } }
    : {},
  account: { accountLinking: { allowDifferentEmails: true } },
  disabledPaths: [...consoleDeviceDisabledPaths],
  databaseHooks: {
    account: {
      create: {
        async after(account, context) {
          await adoptGitHubEmail(account, context)
          await bindGitHubInvitations(account, context)
        },
      },
      update: {
        async after(account, context) {
          await adoptGitHubEmail(account, context)
          await bindGitHubInvitations(account, context)
        },
      },
    },
    session: {
      create: {
        async before(session, context) {
          const team = await sessionTeam(session.userId, context, useDatabase("default").db)
          return { data: { ...session, activeOrganizationId: team ?? null } }
        },
      },
    },
  },
  plugins: [
    consoleOrganization({ database: () => useDatabase("default").db }),
    keepInvitationEmailPrivate(),
    passkey({ rpName: "ViteHub Console", registration: passkeySignUp }),
    keepConsoleSignInMethod(),
    refuseConsoleTeamWrites(),
    ...consoleCliDeviceFlow({ database: () => useDatabase("default").db }),
    ...mcpOAuth({ loginPage: "/oauth", provider: { allowPublicClientPrelogin: true }, resource: `${requestOrigin}/mcp/account`, scopes: Object.keys(consoleOAuthScopes) }),
  ],
}))
