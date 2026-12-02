import { defineErrors } from "@vite-hub/runtime"
import { APIError } from "better-auth/api"
import { decryptOAuthToken } from "better-auth/oauth2"
import { adminRoleGrant } from "./admins.ts"
import { checkGitHubOrgMember } from "./github.ts"
import { authCloudflareEnv } from "./request.ts"

import type { Result, ResultError, ViteHubContext } from "@vite-hub/runtime"
import type { Account, AuthContext, BetterAuthOptions, BetterAuthPlugin, User } from "better-auth"
import type { AdminEntry } from "./admins.ts"
import type { GitHubOrgMemberErrorCode } from "./github.ts"

/** Why `checkAuthMember()` did not let a user in. */
export type AuthMemberErrorCode = "AUTH_NOT_MEMBER" | "AUTH_GITHUB_UNAVAILABLE"

// Reuse a confirmed organization membership for this long, as `access.policy` reuses an allowed answer.
const orgCacheMs = 300_000

/** The variable that lists who may sign up and sign in. */
export const membersVariable = "VITEHUB_MEMBERS"

/** One `VITEHUB_MEMBERS` entry. */
export type MemberEntry =
  | { kind: "account", providerId: string, accountId: string }
  | { kind: "email", email: string }
  | { kind: "domain", domain: string }
  | { kind: "github-org", org: string }

// Keep published codes stable. The docs build writes a page for each code.
const memberErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/auth/diagnostics",
  codes: {
    // Config errors. Auth throws them when it reads `VITEHUB_MEMBERS`, so every request fails until the host is fixed.
    AUTH_MEMBERS_ENTRY_INVALID: {
      why: ({ entry, reason }: { entry: string, reason: string }) => `\`VITEHUB_MEMBERS\` has the entry \`${entry}\`. ${reason}`,
      fix: "Separate the entries with commas. Write each entry as `github:<account id>`, `<email>`, `@<email domain>`, or `github-org:<organization login>`, for example `VITEHUB_MEMBERS=github:22072217,ada@example.com,@acme.com,github-org:acme`. Run `gh api users/<login> --jq .id` to get a GitHub account id.",
    },
    AUTH_MEMBERS_SESSION_STORE_REQUIRED: {
      why: "`VITEHUB_MEMBERS` is set, but Auth has no Better Auth `database` or `secondaryStorage` adapter. Auth cannot end the session of a person who leaves the list when the session lives only in a cookie.",
      fix: "Set `database: authDatabase()` with `import { authDatabase } from 'vite-hub/auth/database'`, or return another Better Auth adapter. Or unset `VITEHUB_MEMBERS`.",
    },

    // Runtime error. A refused sign-up or sign-in answers `403` with this code. An OAuth sign-in redirects with `?error=AUTH_NOT_MEMBER`.
    AUTH_NOT_MEMBER: {
      why: "`VITEHUB_MEMBERS` does not list this account, its verified email, its email domain, or a GitHub organization that it is an active member of.",
      fix: "Add the person to `VITEHUB_MEMBERS` on the host, for example `github:22072217` or `ada@example.com`, and ask them to sign in again. An email or domain entry matches only an email that the sign-in provider verified.",
    },
  },
})

function invalidEntry(entry: string, reason: string): Error {
  return memberErrors.AUTH_MEMBERS_ENTRY_INVALID({ entry, reason })
}

function parseEntry(entry: string): MemberEntry {
  if (entry.startsWith("@")) {
    const domain = entry.slice(1).toLowerCase()
    if (!domain || domain.includes("@")) throw invalidEntry(entry, "A domain entry is `@` and the email domain, such as `@acme.com`.")
    return { kind: "domain", domain }
  }
  if (entry.includes("@") && !entry.includes(":")) {
    if (entry.indexOf("@") !== entry.lastIndexOf("@")) throw invalidEntry(entry, "An email has one `@`.")
    return { kind: "email", email: entry.toLowerCase() }
  }
  const separator = entry.indexOf(":")
  const providerId = separator > 0 ? entry.slice(0, separator).trim().toLowerCase() : ""
  const value = separator > 0 ? entry.slice(separator + 1).trim() : ""
  if (!providerId || !value) throw invalidEntry(entry, "It is not an email, a domain, or `<provider>:<account id>`.")
  if (providerId === "github-org") return { kind: "github-org", org: value }
  if (providerId === "email" || providerId === "credential") throw invalidEntry(entry, "Write an email entry as the email alone, such as `ada@example.com`.")
  // A GitHub login can change, and someone else can take the old one. The numeric id stays with the account.
  if (providerId === "github" && !/^\d+$/.test(value)) throw invalidEntry(entry, "A GitHub entry needs the numeric account id, not the login.")
  return { kind: "account", providerId, accountId: value }
}

/** The entries of `VITEHUB_MEMBERS`, separated by commas. An unset or empty variable lets everyone in. */
export function readMembers(event?: ViteHubContext): MemberEntry[] {
  const env: Record<string, unknown> = { ...globalThis.process?.env, ...authCloudflareEnv(event) }
  const value = env[membersVariable]
  if (typeof value !== "string") return []
  return value.split(",").map(entry => entry.trim()).filter(Boolean).map(parseEntry)
}

export function formatMemberEntry(entry: MemberEntry): string {
  switch (entry.kind) {
    case "account": return `${entry.providerId}:${entry.accountId}`
    case "email": return entry.email
    case "domain": return `@${entry.domain}`
    case "github-org": return `github-org:${entry.org}`
  }
}

/** Fails when `VITEHUB_MEMBERS` is set but Auth stores no sessions. */
export function assertMembersSessionStore(members: readonly MemberEntry[], hasSessionStore: boolean): void {
  if (members.length && !hasSessionStore) throw memberErrors.AUTH_MEMBERS_SESSION_STORE_REQUIRED()
}

/** The GitHub provider asks for `read:org` when an entry names a GitHub organization, so Auth can check the membership. */
export function withMemberScopes(
  members: readonly MemberEntry[],
  socialProviders: BetterAuthOptions["socialProviders"],
): BetterAuthOptions["socialProviders"] {
  const github = socialProviders?.github
  if (!github || !members.some(entry => entry.kind === "github-org")) return socialProviders
  const withReadOrg = <T extends { scope?: string[] }>(options: T): T =>
    options.scope?.includes("read:org") ? options : { ...options, scope: [...options.scope ?? [], "read:org"] }
  return { ...socialProviders, github: typeof github === "function" ? async () => withReadOrg(await github()) : withReadOrg(github) }
}

/** The error of a user that `VITEHUB_MEMBERS` does not let in. */
export function notMemberError(): ResultError<"AUTH_NOT_MEMBER"> {
  return memberErrors.AUTH_NOT_MEMBER()
}

/** The answer that Auth sends for a refused sign-up or sign-in. */
function notMember(): APIError {
  const error = notMemberError()
  return new APIError("FORBIDDEN", { code: error.code, message: error.why })
}

type GitHubUnavailable = ResultError<"AUTH_GITHUB_UNAVAILABLE">

const isGitHubUnavailable = (error: ResultError<GitHubOrgMemberErrorCode | AuthMemberErrorCode>): error is GitHubUnavailable => error.code === "AUTH_GITHUB_UNAVAILABLE"

// A GitHub outage must not let anyone in, and must not end a session either: the request fails instead.
const unavailable = (error: GitHubUnavailable) => new APIError("SERVICE_UNAVAILABLE", { code: error.code, message: error.why })

type MemberUser = Pick<User, "id" | "email" | "emailVerified"> & Record<string, unknown>
type MemberAccount = Pick<Account, "providerId" | "accountId" | "accessToken">

export interface MembersGate {
  /** The entries as `VITEHUB_MEMBERS` writes them, for the Console. */
  entries: readonly string[]
  /**
   * Whether the list lets `user` in now: a verified email or its domain, a linked account, a listed admin, the admin
   * role, or an active membership of a listed GitHub organization. Returns `AUTH_GITHUB_UNAVAILABLE` when GitHub cannot answer.
   */
  check: (context: AuthContext, user: MemberUser) => Promise<Result<void, AuthMemberErrorCode>>
  /** `check` as a boolean for Better Auth hooks. Throws a `503` when GitHub cannot answer. */
  allows: (context: AuthContext, user: MemberUser) => Promise<boolean>
  /** Refuses the sign-up of a person that the list cannot let in. */
  databaseHooks: (context: AuthContext) => NonNullable<BetterAuthOptions["databaseHooks"]>
  /** Remove a refused signup only when this endpoint created its user. */
  cleanup: (context: AuthContext, userId: string, endpoint: object | null | undefined) => Promise<void>
  /** The error to throw for a refused sign-in. */
  refusal: () => APIError
}

/**
 * Builds the check of `VITEHUB_MEMBERS`. The accounts and verified emails in `VITEHUB_ADMINS` and users with the admin
 * role of `admin()` are always members.
 */
export function createMembersGate(members: readonly MemberEntry[], admins: readonly AdminEntry[], plugins: readonly BetterAuthPlugin[]): MembersGate {
  const signUps = new WeakMap<object, { ids: Set<string>, emails: Set<string> }>()
  const signUpOf = (endpoint: object) => {
    const signUp = signUps.get(endpoint) ?? { ids: new Set<string>(), emails: new Set<string>() }
    signUps.set(endpoint, signUp)
    return signUp
  }
  const isSignUp = (endpoint: object | null | undefined, user: Pick<User, "id" | "email">) => {
    const signUp = endpoint ? signUps.get(endpoint) : undefined
    return Boolean(signUp && (signUp.ids.has(user.id) || signUp.emails.has(user.email.toLowerCase())))
  }
  const cleanup = async (context: AuthContext, userId: string, endpoint: object | null | undefined) => {
    const user = endpoint ? await context.internalAdapter.findUserById(userId) : null
    if (!endpoint || !user || !isSignUp(endpoint, user)) return
    const signUp = signUpOf(endpoint)
    signUp.ids.delete(userId)
    signUp.emails.delete(user.email.toLowerCase())
    await context.internalAdapter.deleteUser(userId)
  }
  const accounts = [...members.flatMap(entry => entry.kind === "account" ? [entry] : []), ...admins.flatMap(entry => "email" in entry ? [] : [entry])]
  const adminEmails = admins.flatMap(entry => "email" in entry ? [entry.email] : [])
  const orgs = members.flatMap(entry => entry.kind === "github-org" ? [entry.org] : [])
  const adminRole = plugins.some(plugin => plugin.id === "admin") ? adminRoleGrant(plugins, membersVariable).role : undefined

  const emailListed = (email: string) => {
    const address = email.toLowerCase()
    return adminEmails.includes(address) || members.some(entry => (entry.kind === "email" && entry.email === address) || (entry.kind === "domain" && address.endsWith(`@${entry.domain}`)))
  }
  const accountListed = (account: MemberAccount) => accounts.some(entry => entry.providerId === account.providerId && entry.accountId === account.accountId)

  /** `true` for an active membership of a listed organization, the GitHub outage error, or `false`. */
  const orgMember = async (context: AuthContext, account: MemberAccount): Promise<boolean | GitHubUnavailable> => {
    if (account.providerId !== "github" || !account.accessToken || !orgs.length) return false
    const token = await decryptOAuthToken(account.accessToken, context)
    let outage: GitHubUnavailable | undefined
    for (const org of orgs) {
      const [error] = await checkGitHubOrgMember(token, org, { cacheMs: orgCacheMs })
      if (!error) return true
      if (isGitHubUnavailable(error)) outage = error
    }
    return outage ?? false
  }

  const isAdmin = (user: Record<string, unknown> | null) => {
    const role = user?.role
    return Boolean(adminRole && typeof role === "string" && role.split(",").some(name => name.trim() === adminRole))
  }

  const check = async (context: AuthContext, user: MemberUser): Promise<Result<void, AuthMemberErrorCode>> => {
    if (user.emailVerified && emailListed(user.email)) return [undefined, undefined]
    if (isAdmin(user)) return [undefined, undefined]
    const linked = await context.internalAdapter.findAccounts(user.id)
    if (linked.some(accountListed)) return [undefined, undefined]
    let outage: GitHubUnavailable | undefined
    for (const account of linked) {
      const answer = await orgMember(context, account)
      if (answer === true) return [undefined, undefined]
      if (answer) outage = answer
    }
    return [outage ?? notMemberError(), undefined]
  }

  const allows = async (context: AuthContext, user: MemberUser) => {
    const [error] = await check(context, user)
    if (error && isGitHubUnavailable(error)) throw unavailable(error)
    return !error
  }

  return {
    entries: members.map(formatMemberEntry),
    check,
    allows,
    cleanup,
    refusal: notMember,
    databaseHooks: context => ({
      user: {
        create: {
          // Better Auth creates the user before its first account, so an account or organization entry decides then.
          before: async (user, endpoint) => {
            // The app's own hooks run after this one and can give the admin role, so with `admin()` the account decides.
            if (!emailListed(user.email) && !adminRole && !accounts.length && !orgs.length) throw notMember()
            if (endpoint && typeof user.email === "string") signUpOf(endpoint).emails.add(user.email.toLowerCase())
          },
          after: async (user, endpoint) => {
            if (endpoint) signUpOf(endpoint).ids.add(user.id)
          },
        },
      },
      account: {
        create: {
          // Only this endpoint's new users need signup validation; linking never deletes an existing user.
          // The email can be unverified here: Auth creates no session until the email is verified.
          before: async (account, endpoint) => {
            if (!endpoint) return
            const user = await context.internalAdapter.findUserById(account.userId)
            if (!user || !isSignUp(endpoint, user)) return
            const answer = emailListed(user.email) || isAdmin(user) || accountListed(account) || await orgMember(context, account)
            if (answer === true) return
            // Without a transaction, Better Auth would keep the user of a refused sign-up.
            await cleanup(context, user.id, endpoint)
            throw answer ? unavailable(answer) : notMember()
          },
        },
      },
    }),
  }
}
