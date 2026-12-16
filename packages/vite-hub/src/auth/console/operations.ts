import * as v from "valibot"

import { authConsoleActionOperations, authConsoleImpersonationOperations, authConsoleReadOperations, authConsoleSignUpOperation } from "../../console/runtime/auth-operations.ts"
import { defineConsoleOperation, text } from "../../console/runtime/server/operations.ts"

import type { AuthConsole, AuthConsoleErrorCode, AuthConsoleMutation } from "@vite-hub/auth/console-runtime"
import type { AnyOperation, OperationDefinition, OperationKind } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { StandardSchemaV1 } from "@standard-schema/spec"

const authId = v.pipe(text, v.minLength(1), v.maxLength(512))
const authQuery = {
  filter: v.optional(v.picklist(["all", "admins", "banned", "agents"])),
  limit: v.optional(v.number()),
  offset: v.optional(v.number()),
  search: v.optional(v.pipe(text, v.maxLength(200))),
  userId: v.optional(authId),
}
const authValue = v.union([text, v.number(), v.boolean(), v.null(), v.array(text), v.array(v.number())])

function authRead<Input>(
  name: keyof typeof authConsoleReadOperations,
  description: string,
  input: StandardSchemaV1<unknown, Input>,
  read: (api: AuthConsole, request: Request, input: Input) => Promise<Result<unknown, AuthConsoleErrorCode>>,
): OperationDefinition<Input, unknown, string, unknown> {
  return defineConsoleOperation({
    description,
    exclude: { mcp: "It reads personal data of app users. Open the Console Auth section, or run `vitehub auth`." },
    input,
    kind: "read",
    name: authConsoleReadOperations[name],
    run: async (value, ctx) => (await import("./auth.ts")).runAuthConsoleRead(ctx, (api, request) => read(api, request, value)),
    section: "auth",
  })
}

function authAction<Input>(
  action: keyof typeof authConsoleActionOperations,
  description: string,
  kind: Exclude<OperationKind, "read">,
  input: StandardSchemaV1<unknown, Input>,
  mutation: (input: Input) => AuthConsoleMutation,
  positional: string,
  report: (input: Input) => string,
): OperationDefinition<Input, unknown, string, unknown> {
  return defineConsoleOperation({
    cli: { positional: [positional] },
    description,
    ...(action === "setRole" ? { mcp: { catalog: true } } : { exclude: { mcp: "It changes the account of an app user. Use the Console Auth section." } }),
    input,
    kind,
    name: authConsoleActionOperations[action],
    run: async (value, ctx) => (await import("./auth.ts")).runAuthConsoleAction(ctx, mutation(value)),
    report: (_output, input) => report(input),
    section: "auth",
  })
}

/** The Console operations of the Auth section. The Console registers them only when the app has Auth. */
export const authConsoleOperations: readonly AnyOperation[] = [
  authRead("describe", "Describe the Auth of the app: its pages, user fields, and the actions that this access may run.", v.strictObject({}), (api, request) => api.describe(request)),
  authRead("overview", "Count the users, new users, active sessions, and approved Agents of the app, with its recent Auth events.", v.strictObject({}), api => api.overview()),
  authRead("activity", "List recent Auth events, newest first, one page at a time.", v.strictObject({
    cursor: v.optional(v.pipe(text, v.maxLength(2048))),
    group: v.optional(v.picklist(["sign-in", "admin", "agents", "organizations"])),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))),
    userId: v.optional(authId),
  }), (api, _request, input) => api.activity(input)),
  authRead("users", "List the users of the app, one page at a time.", v.strictObject(authQuery), (api, _request, input) => api.users(input)),
  authRead("user", "Read one user with its sessions, accounts, Agent clients, and organizations.", v.strictObject({ id: authId }), (api, request, input) => api.user(input.id, request)),
  authRead("sessions", "List the active sessions of the app, one page at a time.", v.strictObject(authQuery), (api, _request, input) => api.sessions(input)),
  authRead("organizations", "List the organizations of the app, one page at a time.", v.strictObject(authQuery), (api, _request, input) => api.organizations(input)),
  authRead("organization", "Read one organization with its members and invitations, one page at a time.", v.strictObject({ ...authQuery, id: authId }), (api, _request, { id, ...query }) => api.organization(id, query)),
  authRead("agents", "List the Agent clients that users granted access, one page at a time.", v.strictObject(authQuery), (api, _request, input) => api.agents(input)),
  authAction("ban", "Ban a user, with an optional reason and expiry in seconds.", "write", v.strictObject({ expiresIn: v.optional(v.number()), reason: v.optional(v.pipe(text, v.maxLength(1000))), userId: authId }), input => ({ action: "ban", ...input }), "userId", ({ userId }) => `Banned the user ${userId}.`),
  authAction("unban", "Lift the ban of a user.", "write", v.strictObject({ userId: authId }), input => ({ action: "unban", ...input }), "userId", ({ userId }) => `Lifted the ban of the user ${userId}.`),
  authAction("remove", "Delete a user and its sessions and accounts.", "destructive", v.strictObject({ userId: authId }), input => ({ action: "remove", ...input }), "userId", ({ userId }) => `Deleted the user ${userId}.`),
  authAction("revokeSessions", "Sign a user out of every session.", "destructive", v.strictObject({ userId: authId }), input => ({ action: "revokeSessions", ...input }), "userId", ({ userId }) => `Signed the user ${userId} out of every session.`),
  authAction("setRole", "Replace the role of an app user.", "write", v.strictObject({ role: authId, userId: authId }), input => ({ action: "setRole", ...input }), "userId", ({ role, userId }) => `Gave the user ${userId} the role ${role}.`),
  authAction("editField", "Change one field of a user.", "write", v.strictObject({ field: authId, userId: authId, value: authValue }), input => ({ action: "editField", ...input }), "userId", ({ field, userId }) => `Changed the field ${field} of the user ${userId}.`),
  authAction("revokeSession", "End one session.", "destructive", v.strictObject({ id: authId }), input => ({ action: "revokeSession", ...input }), "id", ({ id }) => `Ended the session ${id}.`),
  authAction("revokeConsent", "Revoke the access that a user granted an Agent client.", "destructive", v.strictObject({ id: authId }), input => ({ action: "revokeConsent", ...input }), "id", ({ id }) => `Revoked the consent ${id} of an Agent client.`),
  defineConsoleOperation({
    cli: { positional: ["mode"] },
    description: "Choose who may sign up: `invite` admits a new person only with a pending invitation, `open` admits anyone that VITEHUB_MEMBERS allows. Existing users keep signing in.",
    exclude: { mcp: "It changes who may sign up. Use the Console Auth section." },
    input: v.strictObject({ mode: v.picklist(["invite", "open"]) }),
    kind: "write",
    name: authConsoleSignUpOperation,
    run: async ({ mode }, ctx) => (await import("./auth.ts")).runAuthConsoleSignUpMode(ctx, mode),
    report: ({ mode }) => mode === "open" ? "Anyone that VITEHUB_MEMBERS allows may sign up." : "A new person needs a pending invitation to sign up.",
    section: "auth",
  }),
  defineConsoleOperation({
    description: "Check that the caller may open the app in the browser as a user, and return the app path to open. The Console then signs an impersonate Site access token. The browser must be signed in to the app with the email of the person who asks.",
    exclude: { mcp: "It opens the app in a browser. Use the Console Auth section." },
    input: v.strictObject({ userId: authId }),
    kind: "write",
    name: authConsoleImpersonationOperations.start,
    run: async ({ userId }, ctx) => (await import("./auth.ts")).checkImpersonation(ctx, userId),
    report: (_output, { userId }) => `The app can open as the user ${userId}.`,
    section: "auth",
  }),
  defineConsoleOperation({
    description: "Check that impersonation is on, and return the app path to open. The Console then signs a Site access token that ends the impersonation of the browser that opens it and restores the administrator's session.",
    exclude: { mcp: "It opens the app in a browser. Use the Console Auth section." },
    input: v.strictObject({}),
    kind: "write",
    name: authConsoleImpersonationOperations.stop,
    run: async (_input, ctx) => (await import("./auth.ts")).checkImpersonation(ctx),
    report: () => "The app can end the impersonation.",
    section: "auth",
  }),
]
