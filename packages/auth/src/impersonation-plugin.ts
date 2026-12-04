import { APIError } from "better-auth"
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth"

const credentialPaths: ReadonlySet<string> = new Set([
  "/account-info",
  "/admin/impersonate-user",
  "/api-key/create",
  "/api-key/update",
  "/change-email",
  "/change-password",
  "/email-otp/change-email",
  "/email-otp/request-email-change",
  "/get-access-token",
  "/link-social",
  "/one-time-token/generate",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/phone-number/verify",
  "/refresh-token",
  "/two-factor/disable",
  "/two-factor/enable",
  "/two-factor/generate-backup-codes",
  "/unlink-account",
])
const identityFields = ["displayUsername", "username"]
const credentialPrefixes = ["/device/", "/mcp/", "/oauth2/"]
const grantReads = /^\/oauth2\/(?:get-|public-client|userinfo)|^\/mcp\/get-session$/

function createsCredential(path: string | undefined, body: unknown): boolean {
  if (!path) return false
  if (path === "/update-user") return typeof body === "object" && body !== null && identityFields.some(field => field in body)
  return credentialPaths.has(path) || (credentialPrefixes.some(prefix => path.startsWith(prefix)) && !grantReads.test(path))
}

type SessionUpdateBefore = NonNullable<NonNullable<NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>["update"]>["before"]>

function keptExpiry(...[data, endpoint]: Parameters<SessionUpdateBefore>): Date | undefined {
  const current = endpoint?.context.session?.session
  if (!current?.impersonatedBy || !data.expiresAt) return
  if (new Date(data.expiresAt).getTime() > new Date(current.expiresAt).getTime()) return current.expiresAt
}

/**
 * Better Auth runs the app's database hooks after plugin hooks and gives each hook the original update. An app
 * `session.update.before` that returns `{ data: { ...data } }` would restore the refreshed expiry, so its result
 * keeps the impersonation expiry too.
 */
export function withImpersonationExpiry(hooks: BetterAuthOptions["databaseHooks"]): BetterAuthOptions["databaseHooks"] {
  const before = hooks?.session?.update?.before
  if (!before) return hooks
  return {
    ...hooks,
    session: {
      ...hooks.session,
      update: {
        ...hooks.session?.update,
        async before(data, endpoint) {
          const result = await before(data, endpoint)
          if (typeof result !== "object") return result
          const expiresAt = keptExpiry({ ...data, ...result.data }, endpoint)
          return expiresAt ? { data: { ...result.data, expiresAt } } : result
        },
      },
    },
  }
}

/**
 * Keeps a Better Auth admin impersonation session inside its bounds. The session never gets a later expiry, and it
 * cannot create credentials, change how the user signs in, or start another impersonation. ViteHub adds this plugin
 * with the admin plugin.
 */
export function createImpersonationPlugin(): BetterAuthPlugin {
  return {
    id: "vitehub-impersonation",
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            update: {
              async before(data, endpoint) {
                const expiresAt = keptExpiry(data, endpoint)
                if (expiresAt) return { data: { expiresAt } }
              },
            },
          },
        },
      },
    }),
    hooks: {
      before: [{
        matcher: ctx => ("operationId" in ctx && ctx.operationId === "setPassword") || createsCredential(ctx.path, ctx.body),
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx, { disableRefresh: true })
          if (!session?.session.impersonatedBy) return
          throw new APIError("FORBIDDEN", {
            code: "IMPERSONATION_FORBIDDEN",
            message: "An impersonation session cannot create credentials, change how the user signs in, or start another impersonation. Stop impersonating first.",
          })
        }),
      }],
    },
  }
}
