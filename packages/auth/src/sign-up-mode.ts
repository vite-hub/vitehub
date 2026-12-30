/**
 * Owns the sign-up mode: `invite` lets a new user in only with a pending invitation, `open` lets in anyone that
 * `VITEHUB_MEMBERS` allows. Callers rely on these rules: Auth installs the gate only in Console mode with a database and `admin()`,
 * whose users are the ones who can change the mode; the mode gates only user creation, so sessions and the
 * sign-ins of existing users cost nothing; no stored mode means `invite`; the first non-anonymous user of an empty
 * database, anonymous users, `VITEHUB_ADMINS`, the admin plugin's `createUser`, and server code outside a request always
 * get in; a refusal leaves no
 * user row.
 */
import { APIError, createAuthMiddleware } from "better-auth/api"
import { claimStorage } from "./admin-claim.ts"
import { isAdminEmail } from "./admins.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"

import type { AuthContext, BetterAuthOptions, BetterAuthPlugin, GenericEndpointContext } from "better-auth"
import type { AdminEntry } from "./admins.ts"

/** The id of the Better Auth plugin that gates sign-ups. The Auth Console shows the mode only when it is installed. */
export const signUpModePluginId = "vitehub-sign-up-mode"

/** Who may sign up: `invite` needs an invitation, `open` lets in anyone that `VITEHUB_MEMBERS` allows. */
export type SignUpMode = "invite" | "open"

/**
 * The mode lives in one `verification` row, as the admin claim marker does, because that table exists in every app
 * and a new table would need a schema migration in each of them. No row means `invite`, so only `open` is stored.
 */
export const signUpModeIdentifier = "vitehub-sign-up-mode"

export async function readSignUpMode<Options extends BetterAuthOptions>(context: AuthContext<Options>): Promise<SignUpMode> {
  return (await claimStorage(context).findVerificationValue(signUpModeIdentifier))?.value === "open" ? "open" : "invite"
}

export async function writeSignUpMode<Options extends BetterAuthOptions>(context: AuthContext<Options>, mode: SignUpMode): Promise<void> {
  const storage = claimStorage(context)
  await storage.deleteVerificationByIdentifier(signUpModeIdentifier)
  if (mode === "open") await storage.createVerificationValue({ identifier: signUpModeIdentifier, value: "open", expiresAt: new Date("9999-12-31T00:00:00Z") })
}

function refusal(): APIError {
  const error = authErrorDiagnostics.AUTH_SIGN_UP_INVITATION_REQUIRED()
  return new APIError("FORBIDDEN", { code: error.code, message: error.why })
}

/**
 * Gates user creation by the stored sign-up mode. An invitation is a pending, unexpired `organization()` invitation
 * for the email that the provider verified. An email that is not verified, such as one from an email and password
 * sign-up, matches nothing, the same as in `VITEHUB_MEMBERS`. A `VITEHUB_ADMINS` account entry is known only once
 * the account exists, so that sign-up waits for its account, and Auth deletes the user when the account is not listed
 * or when a session comes first, as in a magic link sign-up, which creates no account.
 */
export function createSignUpModePlugin(admins: readonly AdminEntry[], plugins: readonly BetterAuthPlugin[]): BetterAuthPlugin {
  const hasAnonymous = plugins.some(plugin => plugin.id === "anonymous")
  const hasInvitations = plugins.some(plugin => plugin.id === "organization")
  const adminEmails = new Set(admins.filter(isAdminEmail).map(entry => entry.email))
  const adminAccounts = admins.filter(entry => !isAdminEmail(entry))
  const waiting = new WeakMap<object, Set<string>>()

  const requiresInvitation = async (context: AuthContext): Promise<boolean> => {
    if (await readSignUpMode(context) === "open") return false
    const anonymous = hasAnonymous ? await context.internalAdapter.countTotalUsers([{ field: "isAnonymous", value: true }]) : 0
    return await context.internalAdapter.countTotalUsers() > anonymous
  }

  const invited = async (context: AuthContext, email: string): Promise<boolean> => {
    if (!hasInvitations) return false
    const rows = await context.adapter.findMany<{ expiresAt: Date | string | number }>({
      model: "invitation",
      where: [{ field: "email", value: email }, { field: "status", value: "pending" }],
    })
    return rows.some(row => new Date(row.expiresAt).getTime() > Date.now())
  }

  /** Admits or removes a user that waits for a `VITEHUB_ADMINS` account in this endpoint. */
  const settle = async (context: AuthContext, userId: string, endpoint: GenericEndpointContext | null | undefined, listed: boolean): Promise<void> => {
    const emails = endpoint ? waiting.get(endpoint) : undefined
    if (!emails?.size) return
    const user = await context.internalAdapter.findUserById(userId)
    if (!user || !emails.delete(user.email.toLowerCase()) || listed) return
    await context.internalAdapter.deleteUser(user.id)
    throw refusal()
  }

  return {
    id: signUpModePluginId,
    hooks: {
      before: [{
        matcher: ctx => ctx.path === "/sign-up/email",
        handler: createAuthMiddleware(async (ctx) => {
          const options = ctx.context.options.emailAndPassword
          if ((options?.requireEmailVerification || options?.autoSignIn === false) && await requiresInvitation(ctx.context)) throw refusal()
        }),
      }],
    },
    init: (context: AuthContext) => ({
      options: {
        databaseHooks: {
          user: {
            create: {
              before: async (user, endpoint) => {
                if (!endpoint || endpoint.path === "/admin/create-user" || Reflect.get(user, "isAnonymous") === true) return
                if (!await requiresInvitation(context)) return
                const email = user.email.toLowerCase()
                if (user.emailVerified === true && (adminEmails.has(email) || await invited(context, email))) return
                if (!adminAccounts.length) throw refusal()
                const emails = waiting.get(endpoint) ?? new Set<string>()
                waiting.set(endpoint, emails.add(email))
              },
            },
          },
          account: {
            create: {
              before: async (account, endpoint) => {
                const listed = adminAccounts.some(entry => "providerId" in entry && entry.providerId === account.providerId && entry.accountId === account.accountId)
                await settle(context, account.userId, endpoint, listed)
              },
            },
          },
          session: {
            create: {
              before: async (session, endpoint) => {
                await settle(context, session.userId, endpoint, false)
              },
            },
          },
        },
      },
    }),
  }
}
