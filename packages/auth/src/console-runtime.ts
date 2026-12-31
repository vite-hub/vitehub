import type { AuthContext, BetterAuthOptions, User, Where } from "better-auth";
import type { Result } from "@vite-hub/runtime";
import { signedSessionToken } from "./console-session-token.ts";
import { authConsoleError, isAuthConsoleRequestError, result, type AuthConsoleErrorCode } from "./console-errors.ts";
import {
  chunks,
  findLastActiveByUser,
  findManyByIds,
  findProvidersByUser,
  findUserSummaries,
  providersFromAccounts,
  userSummary,
  type ConsoleAdapter,
  type ConsoleRow as Row,
  type ConsoleUserSummary,
} from "./console-queries.ts";
import { defineGrant } from "@vite-hub/runtime/internal/grant";
import { isRecord } from "@vite-hub/internal/object";
import { userAgentDevice } from "@vite-hub/internal/runtime/user-agent";
import { adminClaimPluginId } from "./admin-claim.ts";
import { adminClaimVariable } from "./admin-claim-code.ts";
import { firstAdminPluginId } from "./first-admin.ts";
import { adminRoleFilter } from "./last-admin.ts";
import { adminsPluginId, adminsVariable } from "./admins.ts";
import { accessPolicyPluginId } from "./access-policy.ts";
import { membersVariable } from "./members.ts";
import { readSignUpMode, signUpModePluginId, writeSignUpMode, type SignUpMode } from "./sign-up-mode.ts";
import { authConsoleActionNames, authConsoleEventGroups } from "./console-types.ts";
import { aggregateAuthEventsWithActiveUsers, parseAuthEventList } from "./events.ts";
import type { AuthEventCounts, AuthEventListInput, AuthEventStore } from "./events.ts";
import type {
  AuthConsoleAction,
  AuthConsoleActivity,
  AuthConsoleActivityQuery,
  AuthConsoleEventUser,
  AuthConsoleOverview,
  AuthConsoleAgent,
  AuthConsoleCapability,
  AuthConsoleDescription,
  AuthConsoleField,
  AuthConsoleHostOptions,
  AuthConsoleList,
  AuthConsoleMutation,
  AuthConsoleOptions,
  AuthConsoleOrganization,
  AuthConsoleOrganizationDetail,
  AuthConsolePolicy,
  AuthConsoleQuery,
  AuthConsoleRoles,
  AuthConsoleSession,
  AuthConsoleSessionUser,
  AuthConsoleSignUps,
  AuthConsoleUser,
  AuthConsoleUserDetail,
  AuthConsoleValue,
} from "./console-types.ts";

export type { AuthConsoleErrorCode } from "./console-errors.ts";
export type * from "./console-types.ts";

export interface AuthConsole {
  describe(request?: Request): Promise<Result<AuthConsoleDescription, AuthConsoleErrorCode>>;
  overview(): Promise<Result<AuthConsoleOverview, AuthConsoleErrorCode>>;
  activity(
    query?: AuthConsoleActivityQuery,
  ): Promise<Result<AuthConsoleActivity, AuthConsoleErrorCode>>;
  users(
    query?: AuthConsoleQuery,
  ): Promise<Result<AuthConsoleList<AuthConsoleUser>, AuthConsoleErrorCode>>;
  /** With `request`, the impersonation target check also counts the `impersonate-admins` permission of its session. */
  user(id: string, request?: Request): Promise<Result<AuthConsoleUserDetail, AuthConsoleErrorCode>>;
  sessions(
    query?: AuthConsoleQuery,
  ): Promise<Result<AuthConsoleList<AuthConsoleSession>, AuthConsoleErrorCode>>;
  organizations(
    query?: AuthConsoleQuery,
  ): Promise<Result<AuthConsoleList<AuthConsoleOrganization>, AuthConsoleErrorCode>>;
  organization(
    id: string,
    query?: AuthConsoleQuery,
  ): Promise<Result<AuthConsoleOrganizationDetail, AuthConsoleErrorCode>>;
  agents(
    query?: AuthConsoleQuery,
  ): Promise<Result<AuthConsoleList<AuthConsoleAgent>, AuthConsoleErrorCode>>;
  execute(
    input: AuthConsoleMutation,
    request: Request,
  ): Promise<Result<Response, AuthConsoleErrorCode>>;
  /** Choose who may sign up. Only an app admin may, and the mode gates only the creation of new users. */
  setSignUpMode(mode: SignUpMode, request: Request): Promise<Result<{ mode: SignUpMode }, AuthConsoleErrorCode>>;
  /** End the impersonation of the request's app session and restore the administrator's session cookies. */
  stopImpersonating(request: Request): Promise<Result<Response, AuthConsoleErrorCode>>;
  /** The app session of the request's cookies, read from the database, or `null` without one. */
  session(request: Request): Promise<Result<AuthConsoleSessionUser | null, AuthConsoleErrorCode>>;
}

const string = (value: unknown): string => (typeof value === "string" ? value : "");
const date = (value: unknown): string => {
  const parsed =
    value instanceof Date
      ? value
      : new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : "";
};
const record = (value: unknown): Row => (isRecord(value) ? value : {});
const timestamp = (value: unknown): number => new Date(date(value)).getTime();
const pluginOptions = (plugins: BetterAuthOptions["plugins"], id: string): Row =>
  record(plugins?.find((plugin) => plugin.id === id)?.options);
const disabled = (reason: string): AuthConsoleCapability => ({ enabled: false, reason });
const policyReason = (
  policy: AuthConsolePolicy | AuthConsoleRoles | undefined,
): string | undefined =>
  policy === false
    ? "Read-only in the Auth Definition."
    : typeof policy === "object"
      ? policy.reason || "Read-only in the Auth Definition."
      : undefined;
const publicUser = (row: Row): User => ({
  ...userSummary(row),
  emailVerified: row.emailVerified === true,
  createdAt: new Date(date(row.createdAt)),
  updatedAt: new Date(date(row.updatedAt)),
});
const publicUserFields = [
  "id",
  "name",
  "email",
  "image",
  "emailVerified",
  "createdAt",
  "updatedAt",
];
const equality = (field: string, value: string): Where[] => [{ field, value }];
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
function adminPlugin(options: BetterAuthOptions) {
  const plugin = options.plugins?.find((plugin) => plugin.id === "admin");
  const settings = record(plugin?.options);
  const configured = settings.adminRoles ?? ["admin"];
  return {
    settings,
    roles: (Array.isArray(configured) ? strings(configured) : string(configured).split(",")).map(
      (role) => role.trim(),
    ),
    userIds: strings(settings.adminUserIds),
  };
}
const isAdmin = (admin: ReturnType<typeof adminPlugin>, id: string, role: string): boolean =>
  (role || string(admin.settings.defaultRole) || "user")
    .split(",")
    .some((name) => admin.roles.includes(name)) || admin.userIds.includes(id);
const endpoints: Record<Exclude<AuthConsoleAction, "revokeConsent">, string> = {
  ban: "banUser",
  unban: "unbanUser",
  remove: "removeUser",
  revokeSession: "revokeUserSession",
  revokeSessions: "revokeUserSessions",
  setRole: "setRole",
  editField: "adminUpdateUser",
  impersonate: "impersonateUser",
};
const permissions: Record<Exclude<AuthConsoleAction, "revokeConsent">, Record<string, string[]>> = {
  ban: { user: ["ban"] },
  unban: { user: ["ban"] },
  remove: { user: ["delete"] },
  revokeSession: { session: ["revoke"] },
  revokeSessions: { session: ["revoke"] },
  setRole: { user: ["set-role"] },
  editField: { user: ["update"] },
  impersonate: { user: ["impersonate"] },
};

function pagination(query: AuthConsoleQuery): { offset: number; limit: number } {
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 25;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw authConsoleError(400, "Use a non-negative offset and a limit from 1 to 100.");
  return { offset, limit };
}

function valueFor(value: unknown, field: AuthConsoleField): AuthConsoleValue {
  if (value === null || value === undefined) return null;
  if (field.type === "date") return date(value) || null;
  if (field.type === "string" && typeof value === "string") return value;
  if (field.type === "number" && typeof value === "number" && Number.isFinite(value)) return value;
  if (field.type === "boolean" && typeof value === "boolean") return value;
  if (
    field.type === "string[]" &&
    Array.isArray(value) &&
    value.every((item) => typeof item === "string")
  )
    return value;
  if (
    field.type === "number[]" &&
    Array.isArray(value) &&
    value.every((item) => typeof item === "number" && Number.isFinite(item))
  )
    return value;
  if (field.type === "json") return JSON.stringify(value);
  return null;
}

/** Only additional fields that Better Auth allows in output reach the Console. */
export function describeAuthConsoleFields(
  options: BetterAuthOptions,
  policy: AuthConsoleOptions = {},
): AuthConsoleField[] {
  const fields: AuthConsoleField[] = [];
  for (const key of Object.keys(policy.fields ?? {})) {
    if (!Object.hasOwn(options.user?.additionalFields ?? {}, key))
      throw authConsoleError(400, `The Console field ${key} is not an additional user field.`);
  }
  for (const [key, field] of Object.entries(options.user?.additionalFields ?? {})) {
    if (field.returned === false) continue;
    const configured = policy.fields?.[key];
    const values = Array.isArray(field.type) ? [...field.type] : undefined;
    const type = values ? "string" : field.type;
    const supported = ["string", "number", "boolean", "date", "string[]", "number[]"].includes(
      String(type),
    );
    fields.push({
      key,
      label: configured?.label ?? key,
      type: supported ? (type as AuthConsoleField["type"]) : "json",
      values,
      required: field.required === true,
      computed: false,
      edit:
        configured?.editable === true && supported
          ? { enabled: true }
          : disabled(configured?.reason ?? "This field is read-only in the Auth Definition."),
    });
  }
  for (const [key, column] of Object.entries(policy.columns ?? {})) {
    if (
      fields.some((field) => field.key === key) ||
      Object.hasOwn(options.user?.additionalFields ?? {}, key)
    )
      throw authConsoleError(400, `The computed column ${key} conflicts with a user field.`);
    fields.push({
      key,
      label: column.label,
      type: column.type,
      required: false,
      computed: true,
      edit: disabled("Computed by the app."),
    });
  }
  return fields;
}

function adminsAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const { admins, role } = pluginOptions(plugins, adminsPluginId);
  if (!Array.isArray(admins) || typeof role !== "string") return [];
  const emails = admins.filter((entry) => typeof entry === "string" && entry.includes("@")).length;
  const listed = [...admins.filter((entry) => typeof entry === "string" && !entry.includes("@")), ...(emails ? [`${emails} verified ${emails === 1 ? "email" : "emails"}`] : [])];
  return [`${adminsVariable} gives the ${role} role to ${listed.join(", ")} on sign-in.`];
}

function firstAdminAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const { role } = pluginOptions(plugins, firstAdminPluginId);
  return typeof role === "string" ? [`firstUserAdmin gives the ${role} role to the first user of an empty database.`] : [];
}

function membersAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const { members } = pluginOptions(plugins, accessPolicyPluginId);
  if (!Array.isArray(members) || !members.length) return [];
  const emails = members.filter((entry) => typeof entry === "string" && /^[^@]+@/.test(entry)).length;
  const listed = [...(emails ? [`${emails} ${emails === 1 ? "email" : "emails"}`] : []), ...members.filter((entry) => typeof entry === "string" && !/^[^@]+@/.test(entry))];
  return [`${membersVariable} lets only ${listed.join(", ")}, and the admins, sign up and sign in.`];
}

function adminClaimAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const { role } = pluginOptions(plugins, adminClaimPluginId);
  return typeof role === "string" ? [`${adminClaimVariable} gives the ${role} role to the first signed-in user who enters its code.`] : [];
}

export function createAuthConsole<Options extends BetterAuthOptions>(
  auth: {
    api: object;
    $context: Promise<AuthContext<Options>>;
  },
  policy: AuthConsoleOptions = {},
  events?: AuthEventStore,
  host: AuthConsoleHostOptions = {},
): AuthConsole {
  const readRoles =
    policy.roles && typeof policy.roles === "object" && "read" in policy.roles
      ? policy.roles.read
      : undefined;
  async function context() {
    return await auth.$context;
  }
  /** Use the browser session or attach a stored actor session whose cookie stays inside this API. */
  async function actingRequest(request: Request): Promise<Request> {
    if (host.actor) return await sessionRequest(request, await actorSession(host.actor.email));
    if (!host.bearer) return request;
    const { user, sessionId } = host.bearer;
    const session = sessionId ? await find("session", equality("id", sessionId)) : null;
    if (
      !session || session.userId !== user.id ||
      !(timestamp(session.expiresAt) > Date.now()) || !string(session.token)
    )
      throw authConsoleError(401, "Auth changes need the OAuth user's live login session.");
    if (session.impersonatedBy)
      throw authConsoleError(403, "An impersonation session cannot run bearer Auth changes.");
    return await sessionRequest(request, session);
  }
  /** The newest live app session of the app user with this email that is not an impersonation. */
  async function actorSession(value: string): Promise<Row> {
    if (!(await context()).options.database)
      throw authConsoleError(
        409,
        "Auth changes from the Console run as your app account with one of its stored sessions, and this app keeps sessions only in cookies. Configure a Better Auth database.",
      );
    const email = value.trim().toLowerCase();
    const user = email ? await find("user", equality("email", email)) : null;
    if (!user)
      throw authConsoleError(
        403,
        `No app user has the email of your Console account${email ? `, ${email}` : ""}. Auth changes run as your app account, so sign up to the app with that email and give it an admin role.`,
      );
    const session = (await storedSessions(string(user.id)))
      .filter((row) => !row.impersonatedBy && string(row.token) && timestamp(row.expiresAt) > Date.now())
      .sort((left, right) => timestamp(right.createdAt) - timestamp(left.createdAt))[0];
    if (!session)
      throw authConsoleError(
        401,
        `Auth changes run as your app account, ${email}, with one of its app sessions, and it has none. Sign in to the app as ${email}, then try again.`,
      );
    return session;
  }
  /**
   * The live sessions of a user, from where Better Auth keeps them: `secondaryStorage` or the database. Better Auth's
   * own `listSessions()` reads both.
   */
  async function storedSessions(userId: string): Promise<Row[]> {
    const ctx = await context();
    if (!ctx.internalAdapter)
      throw authConsoleError(409, "The Auth provider cannot resolve the acting app session.");
    const rows: unknown = await ctx.internalAdapter.listSessions(userId);
    return Array.isArray(rows) ? rows.map(record) : [];
  }
  /**
   * The acting request for a check that only reads, such as whether the actor may impersonate a user. Without an app
   * account or a live session of the actor, the check runs without a request and refuses, as describe() does.
   */
  async function readingRequest(request: Request): Promise<Request | undefined> {
    try {
      return await actingRequest(request);
    } catch (cause) {
      if (host.actor && isAuthConsoleRequestError(cause)) return undefined;
      throw cause;
    }
  }
  /** A request with only the signed session cookie of a stored session. It holds no client cookie or bearer header. */
  async function sessionRequest(request: Request, session: Row): Promise<Request> {
    const ctx = await context();
    if (!ctx.authCookies || !ctx.secret)
      throw authConsoleError(409, "The Auth provider cannot resolve the acting app session.");
    const signed = await signedSessionToken(ctx.secret, string(session.token));
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    headers.set("cookie", `${ctx.authCookies.sessionToken.name}=${signed}`);
    return new Request(request.url, { method: request.method, headers });
  }
  /** Role per user id: the app's computed role, else the stored one. */
  async function rolesOf(rows: Row[]): Promise<Map<string, string>> {
    const computed = readRoles ? await readRoles(rows.map(publicUser)) : {};
    return new Map(
      rows.map((row) => [string(row.id), string(computed[string(row.id)]) || string(row.role)]),
    );
  }
  type AppSession = { session: Row; user: Row };
  type PermissionCheck = { ok: true; allowed: boolean } | { ok: false };
  function endpoint(name: string) {
    const fn: unknown = Reflect.get(auth.api, name);
    if (typeof fn !== "function") return undefined;
    // SAFETY: Better Auth plugin endpoints on auth.api accept `{ headers?, body?, query?, asResponse? }` and return a Promise.
    return fn as (input: { headers?: Headers; body?: Row; asResponse?: boolean; query?: Row }) => Promise<unknown>;
  }
  async function call(name: string, request: Request, body?: Row, asResponse = false): Promise<unknown> {
    const run = endpoint(name);
    if (!run) throw authConsoleError(409, "The required Better Auth plugin endpoint is not installed.");
    return await run({ headers: request.headers, body, query: { disableRefresh: true }, asResponse });
  }
  /** The stored app session of the request, without a cookie cache read or a refresh write. */
  async function appSession(request: Request): Promise<AppSession | null> {
    const getSession = endpoint("getSession");
    if (!getSession) return null;
    const value = record(await getSession({ headers: request.headers, query: { disableCookieCache: true, disableRefresh: true } }));
    return value.session && value.user ? { session: record(value.session), user: record(value.user) } : null;
  }
  const sessionPreservingPlugins = new Set(["admin", "vitehub-impersonation", "vitehub-request-log", adminsPluginId, firstAdminPluginId, signUpModePluginId, accessPolicyPluginId]);
  async function evaluatePermission(ctx: AuthContext<Options>, request: Request, session: AppSession | null, required: Record<string, string[]>): Promise<PermissionCheck> {
    const run = endpoint("userHasPermission");
    if (!run) return { ok: false };
    try {
      const needsHeaders =
        typeof ctx.options.baseURL === "object" ||
        ctx.options.hooks?.before ||
        ctx.options.hooks?.after ||
        ctx.options.plugins?.some((plugin) =>
          plugin.endpoints?.getSession || (plugin.hooks && !sessionPreservingPlugins.has(plugin.id)),
        );
      if (session && !needsHeaders) {
        const admin = adminPlugin(ctx.options);
        const role = string(session.user.role);
        if (!admin.userIds.includes(string(session.user.id)) && role) {
          return { ok: true, allowed: record(await run({ body: { role, permissions: required } })).success === true };
        }
      }
      return { ok: true, allowed: record(await call("userHasPermission", request, { permissions: required })).success === true };
    } catch {
      return { ok: false };
    }
  }
  async function permitted(request: Request, required: Record<string, string[]>, session?: AppSession | null) {
    if (session === null) return false;
    const checked = await evaluatePermission(await context(), request, session ?? null, required);
    return checked.ok && checked.allowed;
  }
  const storageCapability = (ctx: AuthContext<Options>): AuthConsoleCapability =>
    ctx.options.database
      ? { enabled: true }
      : disabled("Auth has no durable database. Configure a Better Auth database adapter to inspect stored users and sessions.");
  async function actionReason(
    action: AuthConsoleAction,
    state: { storage: AuthConsoleCapability; request?: Request; noSession?: string; session: AppSession | null; hasPermission: (required: Record<string, string[]>) => Promise<PermissionCheck> },
  ): Promise<string | undefined> {
    let reason =
      action === "impersonate" && host.bearer
        ? "Impersonation needs the browser's app session."
        : action === "impersonate" && !host.impersonation
          ? "Impersonation is off in the Console configuration."
          : undefined;
    reason ??= policyReason(policy.actions?.[action]) ?? (action === "setRole" ? policyReason(policy.roles) : undefined);
    if (!reason && !state.storage.enabled) reason = state.storage.reason;
    if (!reason && action === "revokeConsent")
      reason = "Better Auth has no admin endpoint to revoke one user's client grant. Deleting a consent alone does not revoke issued tokens.";
    if (!reason && action !== "revokeConsent" && !endpoint(endpoints[action])) reason = "Enable the Better Auth admin plugin.";
    if (!reason && action === "impersonate" && !events) reason = "Add events.store to defineAuth() so that impersonation is recorded.";
    if (!reason && !state.request) reason = state.noSession ?? "Sign in with an app session to run this action.";
    if (!reason && action === "impersonate" && string(state.session?.session.impersonatedBy))
      reason = "This browser already impersonates a user. Stop impersonating first.";
    if (!reason && state.request && action !== "revokeConsent") {
      if (!state.session) return "Sign in with an app admin session to run this action.";
      const checked = await state.hasPermission(permissions[action]);
      if (!checked.ok) return "Sign in with an app admin session to run this action.";
      if (!checked.allowed) return "Your app session does not have this Better Auth permission.";
    }
    return reason;
  }
  async function features() {
    const ctx = await context();
    const ids = new Set(ctx.options.plugins?.map((plugin) => plugin.id));
    return { ctx, organization: ids.has("organization"), oauth: ids.has("oauth-provider"), mcp: ids.has("mcp") };
  }
  /** `noSession` is why the actions are off when there is no acting request, such as no live session of the actor. */
  async function describe(request?: Request, noSession?: string): Promise<AuthConsoleDescription> {
    const { ctx, organization, oauth, mcp } = await features();
    const storage = storageCapability(ctx);
    const signUpPlugin = ctx.options.plugins?.find((plugin) => plugin.id === signUpModePluginId);
    const [session, signUpMode] = await Promise.all([
      request && storage.enabled ? appSession(request).catch(() => null) : null,
      signUpPlugin ? readSignUpMode(ctx) : undefined,
    ]);
    const impersonatedBy = string(session?.session.impersonatedBy);
    const permissionCache = new Map<string, Promise<PermissionCheck>>();
    const hasPermission = (required: Record<string, string[]>): Promise<PermissionCheck> => {
      if (!request) return Promise.resolve({ ok: false });
      const key = JSON.stringify(required);
      let pending = permissionCache.get(key);
      if (!pending) {
        pending = evaluatePermission(ctx, request, session, required);
        permissionCache.set(key, pending);
      }
      return pending;
    };
    // SAFETY: The Promise.all loop below populates every key in authConsoleActionNames before actions is read.
    const actions = {} as Record<AuthConsoleAction, AuthConsoleCapability>;
    await Promise.all(
      authConsoleActionNames.map(async (action) => {
        const reason = await actionReason(action, { storage, request, noSession, session, hasPermission });
        actions[action] = reason ? disabled(reason) : { enabled: true };
      }),
    );
    const signUps: AuthConsoleSignUps | undefined = signUpPlugin && signUpMode
      ? {
          mode: signUpMode,
          invitations: organization,
          edit: !request
            ? disabled(noSession ?? "Sign in with an app session to change sign-ups.")
            : !session
              ? disabled("Your app session does not have this Better Auth permission.")
              : await hasPermission(permissions.setRole).then((checked) =>
                  checked.ok && checked.allowed
                    ? { enabled: true }
                    : disabled("Your app session does not have this Better Auth permission."),
                ),
        }
      : undefined;
    const fields = describeAuthConsoleFields(ctx.options, policy).map((field) => ({
      ...field,
      edit: field.edit.enabled && !actions.editField.enabled ? actions.editField : field.edit,
    }));
    return {
      access: [...(policy.access ?? []), ...membersAccess(ctx.options.plugins), ...adminsAccess(ctx.options.plugins), ...adminClaimAccess(ctx.options.plugins), ...firstAdminAccess(ctx.options.plugins)],
      actions,
      ...(signUps ? { signUps } : {}),
      fields,
      pages: [
        "overview",
        "users",
        "sessions",
        ...(organization ? ["organizations" as const] : []),
        ...(oauth || mcp ? ["agents" as const] : []),
        "activity",
      ],
      storage,
      events: events
        ? { enabled: true }
        : disabled("Add events.store to defineAuth() to record auth activity."),
      ...(host.impersonation
        ? {
            impersonation: {
              duration: impersonationDuration(ctx.options),
              active:
                impersonatedBy && session
                  ? {
                      user: userSummary(session.user),
                      expiresAt: date(session.session.expiresAt),
                    }
                  : null,
            },
          }
        : {}),
    };
  }
  /** Better Auth's default is one hour. */
  function impersonationDuration(options: BetterAuthOptions): number {
    const seconds = adminPlugin(options).settings.impersonationSessionDuration;
    return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : 3600;
  }
  /** Better Auth refuses banned users and, unless the admin plugin allows it, administrators. */
  async function impersonationTarget(row: Row, request?: Request, session?: AppSession | null): Promise<AuthConsoleCapability> {
    if (host.bearer) return disabled("Impersonation needs the browser's app session.");
    if (row.banned === true && !(timestamp(row.banExpires) < Date.now()))
      return disabled("Better Auth does not open sessions for banned users.");
    const admin = adminPlugin((await context()).options);
    const id = string(row.id);
    const computed = readRoles ? (await rolesOf([row])).get(id) : undefined;
    if (
      (isAdmin(admin, id, string(row.role)) ||
        (computed !== undefined && isAdmin(admin, id, computed))) &&
      admin.settings.allowImpersonatingAdmins !== true &&
      !(request && (await permitted(request, { user: ["impersonate-admins"] }, session)))
    )
      return disabled("Better Auth does not impersonate administrators.");
    return { enabled: true };
  }
  async function activity(query: AuthConsoleActivityQuery = {}): Promise<AuthConsoleActivity> {
    let input: AuthEventListInput;
    try {
      if (query.group !== undefined && !Object.hasOwn(authConsoleEventGroups, query.group))
        throw authConsoleError(400, "Invalid auth activity filters or cursor.");
      input = parseAuthEventList({
        type: query.group ? authConsoleEventGroups[query.group] : undefined,
        userId: query.userId,
        cursor: query.cursor,
        limit: query.limit ?? 25,
      }).query;
    } catch {
      throw authConsoleError(400, "Invalid auth activity filters or cursor.");
    }
    if (!events) return { enabled: false, events: [] };
    const page = await events.list(input);
    const ids = [
      ...new Set(
        page.events.flatMap((event) => [
          ...(event.userId ? [event.userId] : []),
          ...(event.actor.startsWith("user:") ? [event.actor.slice(5)] : []),
        ]),
      ),
    ];
    const ctx = await context();
    const rows =
      ctx.options.database && ids.length
        ? (
            await Promise.all(
              chunks(ids).map((batch) =>
                ctx.adapter.findMany<Row>({
                  model: "user",
                  where: [{ field: "id", operator: "in", value: batch }],
                  select: ["id", "name"],
                  limit: batch.length,
                }),
              ),
            )
          ).flat()
        : [];
    const names = new Map(rows.map((row) => [string(row.id), string(row.name)]));
    const user = (id: string): AuthConsoleEventUser => ({
      id,
      name: names.get(id) || id,
      available: names.has(id),
    });
    return {
      enabled: true,
      events: page.events.map((event) => ({
        id: event.id,
        type: event.type,
        time: event.time,
        actor: event.actor.startsWith("user:") ? user(event.actor.slice(5)) : null,
        subject: event.userId ? user(event.userId) : null,
      })),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  }
  async function overview(): Promise<AuthConsoleOverview> {
    const { ctx, oauth } = await features();
    const now = Date.now();
    const week = new Date(now - 7 * 86400_000);
    const today = new Date(now).toISOString().slice(0, 10);
    const window = {
      from: new Date(Date.parse(`${today}T00:00:00.000Z`) - 29 * 86400_000).toISOString(),
      to: new Date(now + 1).toISOString(),
    };
    const db = ctx.options.database ? ctx.adapter : undefined;
    const persistedSessions =
      db && (!ctx.options.secondaryStorage || ctx.options.session?.storeSessionInDatabase);
    const [users, newUsers, activeSessions, approvedAgents, eventSummary, recent] =
      await Promise.all([
        db ? db.count({ model: "user" }) : null,
        db
          ? db.count({
              model: "user",
              where: [
                { field: "createdAt", operator: "gte", value: week },
                { field: "createdAt", operator: "lte", value: new Date(now) },
              ],
            })
          : null,
        persistedSessions
          ? db.count({
              model: "session",
              where: [{ field: "expiresAt", operator: "gt", value: new Date(now) }],
            })
          : null,
        oauth ? (db ? db.count({ model: "oauthConsent" }) : null) : undefined,
        events ? aggregateAuthEventsWithActiveUsers(events, window, week.toISOString()) : null,
        activity({ limit: 8 }),
      ]);
    const counts = (value: AuthEventCounts): AuthEventCounts => ({
      signIns: value.signIns,
      signUps: value.signUps,
      activeUsers: value.activeUsers,
      methods: Object.fromEntries(Object.entries(value.methods)),
    });
    return {
      users,
      newUsers,
      activeSessions,
      ...(oauth ? { approvedAgents } : {}),
      activeUsers: eventSummary?.activeUsers ?? null,
      window,
      recent,
      analytics: eventSummary
        ? {
            days: eventSummary.analytics.days.map((day) => ({ day: day.day, ...counts(day) })),
            totals: counts(eventSummary.analytics.totals),
          }
        : null,
    };
  }
  async function adapter(): Promise<ConsoleAdapter> {
    const ctx = await context();
    if (!ctx.options.database)
      throw authConsoleError(
        409,
        "Configure a Better Auth database adapter to inspect stored Auth data.",
      );
    return ctx.adapter;
  }
  async function find(model: string, where: Where[]): Promise<Row | null> {
    return await (await adapter()).findOne<Row>({ model, where });
  }
  async function requireOrganization() {
    if (!(await features()).organization) throw authConsoleError(404, "Enable the Better Auth organization plugin.");
  }
  async function callActionHeaders(name: string, request: Request, body: Row | undefined, fallbackError: string, copyCookies: boolean): Promise<Headers> {
    const response = await call(name, request, body, true);
    if (!(response instanceof Response)) throw authConsoleError(502, "Better Auth returned an invalid action response.");
    if (!response.ok) {
      const failure = record(await response.json().catch(() => ({})));
      throw authConsoleError(response.status, string(failure.message) || fallbackError);
    }
    const headers = new Headers({ "cache-control": "no-store" });
    if (copyCookies) for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
    return headers;
  }
  async function list(
    model: string,
    query: AuthConsoleQuery,
    where: Where[] = [],
  ): Promise<AuthConsoleList<Row>> {
    const db = await adapter();
    const { offset, limit } = pagination(query);
    const [items, total] = await Promise.all([
      db.findMany<Row>({ model, where, offset, limit, sortBy: { field: "id", direction: "asc" } }),
      db.count({ model, where }),
    ]);
    return { items, total, offset, limit };
  }
  async function ids(model: string, field: string, where: Where[] = []): Promise<string[]> {
    const db = await adapter();
    const result = new Set<string>();
    const useKeyset = db.id !== "memory" && !where.some((clause) => clause.connector === "OR");
    let lastId: string | undefined;
    for (let offset = 0; ; offset += 500) {
      const rows = await db.findMany<Row>({
        model,
        where: useKeyset && lastId !== undefined
          ? [...where, { field: "id", operator: "gt", value: lastId, connector: "AND" }]
          : where,
        select: ["id", field],
        ...(useKeyset ? {} : { offset }),
        limit: 500,
        sortBy: { field: "id", direction: "asc" },
      });
      for (const row of rows) if (typeof row[field] === "string") result.add(string(row[field]));
      if (rows.length < 500) return [...result].sort();
      if (useKeyset) {
        const nextId = rows.at(-1)?.id;
        if (typeof nextId !== "string" || (lastId !== undefined && nextId === lastId)) return [...result].sort();
        lastId = nextId;
      }
    }
  }
  async function users(query: AuthConsoleQuery = {}): Promise<AuthConsoleList<AuthConsoleUser>> {
    pagination(query);
    if (query.search && query.search.length > 200)
      throw authConsoleError(400, "Search must have at most 200 characters.");
    if (query.filter && !["all", "admins", "banned", "agents"].includes(query.filter))
      throw authConsoleError(400, "Unknown user filter.");
    const where: Where[] = [];
    const { ctx, oauth, mcp } = await features();
    if (query.filter === "banned") where.push({ field: "banned", value: true });
    if (
      ["banned", "admins"].includes(query.filter ?? "") &&
      !ctx.options.plugins?.some((plugin) => plugin.id === "admin")
    )
      return { ...pagination(query), total: 0, items: [] };
    const search = query.search?.trim();
    const searchWhere: Where[] | undefined = search
      ? [
          { field: "name", operator: "contains", value: search, mode: "insensitive", connector: "OR" },
          { field: "email", operator: "contains", value: search, mode: "insensitive", connector: "OR" },
        ]
      : undefined;
    if (searchWhere && where.length === 0 && query.filter !== "admins" && query.filter !== "agents") {
      const result = await list("user", query, searchWhere);
      return { ...result, items: await enrichUsers(result.items) };
    }
    let matches: string[] | undefined;
    let verifiedUserIds = false;
    if (searchWhere) {
      matches = await ids("user", "id", searchWhere);
      verifiedUserIds = true;
    }
    const filterMatches = (allowed: ReadonlySet<string>, fallback?: string[]) =>
      matches ? matches.filter((id) => allowed.has(id)) : (fallback ?? [...allowed].sort());
    if (query.filter === "admins") {
      const admin = adminPlugin(ctx.options);
      const adminIds = readRoles
        ? await computedAdminIds(admin)
        : new Set([
            ...(adminRoleFilter(admin.roles).length ? await ids("user", "id", adminRoleFilter(admin.roles)) : []),
            ...admin.userIds,
          ]);
      if (!matches && (readRoles || admin.userIds.length === 0)) verifiedUserIds = true;
      matches = filterMatches(adminIds);
    }
    if (query.filter === "agents") {
      const approved = oauth || mcp ? await ids("oauthConsent", "userId") : [];
      matches = filterMatches(new Set(approved), approved);
    }
    let result: AuthConsoleList<Row>;
    if (!matches) result = await list("user", query, where);
    else if (where.length === 0 && verifiedUserIds) {
      const { offset, limit } = pagination(query);
      const db = await adapter();
      const items: Row[] = [];
      for (const batchIds of chunks(matches.slice(offset, offset + limit))) {
        items.push(...await db.findMany<Row>({ model: "user", where: [{ field: "id", operator: "in" as const, value: batchIds }], limit: batchIds.length, sortBy: { field: "id", direction: "asc" } }));
      }
      result = { offset, limit, total: matches.length, items };
    } else {
      const { offset, limit } = pagination(query);
      const db = await adapter();
      const batches = chunks(matches);
      result = { offset, limit, total: 0, items: [] };
      for (let index = 0; index < batches.length; index++) {
        const remaining = limit - result.items.length;
        if (remaining === 0) {
          const counts = await Promise.all(batches.slice(index).map((batchIds) => db.count({ model: "user", where: [...where, { field: "id", operator: "in" as const, value: batchIds }] })));
          for (const total of counts) result.total += total;
          break;
        }
        const batchIds = batches[index]!;
        const batchWhere = [...where, { field: "id", operator: "in" as const, value: batchIds }];
        if (offset - result.total >= batchIds.length) {
          result.total += await db.count({ model: "user", where: batchWhere });
          continue;
        }
        const batch = await list("user", { offset: Math.max(0, offset - result.total), limit: remaining }, batchWhere);
        result.total += batch.total;
        result.items.push(...batch.items.slice(0, remaining));
      }
    }
    return { ...result, items: await enrichUsers(result.items) };
  }
  /** A computed role can't be filtered in the database, so this reads every user once, 500 at a time. */
  async function computedAdminIds(admin: ReturnType<typeof adminPlugin>): Promise<Set<string>> {
    const db = await adapter();
    const result = new Set<string>();
    const useKeyset = db.id !== "memory";
    let lastEmail: string | undefined;
    for (let offset = 0; ; offset += 500) {
      const rows = await db.findMany<Row>({
        model: "user",
        ...(useKeyset && lastEmail !== undefined
          ? { where: [{ field: "email", operator: "gt", value: lastEmail }] }
          : {}),
        select: [...publicUserFields, "role"],
        ...(useKeyset ? {} : { offset }),
        limit: 500,
        sortBy: { field: "email", direction: "asc" },
      });
      for (const [id, role] of await rolesOf(rows)) if (isAdmin(admin, id, role)) result.add(id);
      if (rows.length < 500) return result;
      if (useKeyset) {
        const nextEmail = rows.at(-1)?.email;
        if (typeof nextEmail !== "string" || (lastEmail !== undefined && nextEmail === lastEmail)) return result;
        lastEmail = nextEmail;
      }
    }
  }
  async function enrichUsers(rows: Row[], preloadedProviders?: Promise<Map<string, Set<string>> | undefined>): Promise<AuthConsoleUser[]> {
    const db = await adapter();
    const fields = describeAuthConsoleFields((await context()).options, policy);
    const computed = new Map<string, Readonly<Record<string, AuthConsoleValue>>>();
    const publicUsers = rows.map(publicUser);
    const userIds = rows.map((row) => string(row.id));
    const [roles, providersByUser, lastActiveByUser] = await Promise.all([
      rolesOf(rows),
      preloadedProviders ? preloadedProviders.then((cached) => cached ?? findProvidersByUser(db, userIds)) : findProvidersByUser(db, userIds),
      findLastActiveByUser(db, userIds),
      ...Object.entries(policy.columns ?? {}).map(async ([key, column]) => {
        computed.set(key, await column.read(publicUsers));
      }),
    ]);
    return rows.map((row) => {
      const userId = string(row.id);
      return {
        ...userSummary(row),
        role: roles.get(userId) || "user",
        banned: row.banned === true,
        banReason: typeof row.banReason === "string" ? row.banReason : null,
        banExpires: date(row.banExpires) || null,
        createdAt: date(row.createdAt),
        lastActive: lastActiveByUser.get(userId) || null,
        providers: [...(providersByUser.get(userId) ?? [])],
        fields: Object.fromEntries(
          fields.map((field) => [
            field.key,
            valueFor(field.computed ? computed.get(field.key)?.[userId] : row[field.key], field),
          ]),
        ),
      };
    });
  }
  async function sessions(
    query: AuthConsoleQuery = {},
    knownUsers?: ReadonlyMap<string, ConsoleUserSummary>,
  ): Promise<AuthConsoleList<AuthConsoleSession>> {
    const rows = await list("session", query, [
      { field: "expiresAt", operator: "gt", value: new Date() },
      ...(query.userId ? equality("userId", query.userId) : []),
    ]);
    const usersById = await findUserSummaries(await adapter(), rows.items.map((row) => row.userId), knownUsers);
    return {
      ...rows,
      items: rows.items.map((row) => ({
        id: string(row.id),
        user: usersById.get(string(row.userId)) ?? userSummary({ id: row.userId }),
        device: userAgentDevice(string(row.userAgent)),
        createdAt: date(row.createdAt),
        expiresAt: date(row.expiresAt),
        updatedAt: date(row.updatedAt),
      })),
    };
  }
  async function agents(
    query: AuthConsoleQuery = {},
    knownUsers?: ReadonlyMap<string, ConsoleUserSummary>,
  ): Promise<AuthConsoleList<AuthConsoleAgent>> {
    const { oauth, mcp } = await features();
    if (!oauth && !mcp)
      throw authConsoleError(404, "Enable the OAuth provider or MCP plugin to inspect approved clients.");
    const rows = await list("oauthConsent", query, query.userId ? equality("userId", query.userId) : []);
    const db = await adapter();
    const [clients, usersById] = await Promise.all([
      findManyByIds(db, oauth ? "oauthClient" : "oauthApplication", "clientId", rows.items.map((row) => string(row.clientId)), ["clientId", "name"]),
      findUserSummaries(db, rows.items.map((row) => row.userId), knownUsers),
    ]);
    const clientNames = new Map(clients.map((client) => [string(client.clientId), string(client.name)]));
    return {
      ...rows,
      items: rows.items.map((row) => {
        const clientId = string(row.clientId);
        return {
          id: string(row.id),
          clientId,
          name: clientNames.get(clientId) || clientId,
          user: usersById.get(string(row.userId)) ?? userSummary({ id: row.userId }),
          scopes: Array.isArray(row.scopes) ? strings(row.scopes) : string(row.scopes).split(/[ ,]+/).filter(Boolean),
          createdAt: date(row.createdAt),
          lastUsed: date(row.lastUsedAt) || null,
        };
      }),
    };
  }
  function organizationRow(row: Row): AuthConsoleOrganization {
    return {
      id: string(row.id),
      name: string(row.name),
      slug: string(row.slug),
      createdAt: date(row.createdAt),
    };
  }
  async function organizations(
    query: AuthConsoleQuery = {},
  ): Promise<AuthConsoleList<AuthConsoleOrganization>> {
    await requireOrganization();
    const rows = await list("organization", query);
    return { ...rows, items: rows.items.map(organizationRow) };
  }
  async function organization(
    id: string,
    query: AuthConsoleQuery = {},
  ): Promise<AuthConsoleOrganizationDetail> {
    await requireOrganization();
    const row = await find("organization", equality("id", id));
    if (!row) throw authConsoleError(404, "Organization not found.");
    const [members, invitations] = await Promise.all([
      list("member", query, equality("organizationId", id)),
      list("invitation", query, [
        ...equality("organizationId", id),
        { field: "status", value: "pending" },
        { field: "expiresAt", value: new Date(), operator: "gt" },
      ]),
    ]);
    const usersById = await findUserSummaries(
      await adapter(),
      members.items.map((member) => member.userId),
    );
    return {
      ...organizationRow(row),
      membersTotal: members.total,
      invitationsTotal: invitations.total,
      members: members.items.map((member) => ({
        id: string(member.id),
        role: string(member.role),
        user: usersById.get(string(member.userId)) ?? userSummary({ id: member.userId }),
      })),
      invitations: invitations.items.map((invitation) => ({
        id: string(invitation.id),
        email: string(invitation.email),
        role: string(invitation.role),
        expiresAt: date(invitation.expiresAt),
      })),
    };
  }
  async function user(id: string, request?: Request): Promise<AuthConsoleUserDetail> {
    const row = await find("user", equality("id", id));
    if (!row) throw authConsoleError(404, "User not found.");
    const { oauth, mcp, organization } = await features();
    const summary = userSummary(row);
    const knownUsers = new Map([[summary.id, summary]]);
    const accountsPromise = list("account", { limit: 100 }, equality("userId", id));
    const preloadedProviders = accountsPromise.then((fetched) =>
      fetched.total > fetched.items.length ? undefined : providersFromAccounts(fetched.items),
    );
    const [enriched, sessionRows, accounts, agentRows, memberships, target] = await Promise.all([
      enrichUsers([row], preloadedProviders),
      sessions({ userId: id }, knownUsers),
      accountsPromise,
      oauth || mcp ? agents({ userId: id }, knownUsers) : { items: [], total: 0, offset: 0, limit: 25 },
      organization ? list("member", { limit: 100 }, equality("userId", id)) : { items: [], total: 0 },
      host.impersonation ? impersonationTarget(row, request) : undefined,
    ]);
    const orgRows = await findManyByIds(
      await adapter(),
      "organization",
      "id",
      memberships.items.map((membership) => string(membership.organizationId)),
      ["id", "name", "slug", "createdAt"],
    );
    const orgsById = new Map(orgRows.map((org) => [string(org.id), org]));
    return {
      ...(target ? { impersonation: target } : {}),
      emailVerified: row.emailVerified === true,
      user: enriched[0]!,
      sessions: sessionRows,
      accountsTotal: accounts.total,
      organizationsTotal: memberships.total,
      accounts: accounts.items.map((account) => ({
        id: string(account.id),
        provider: string(account.providerId),
        accountId: string(account.accountId),
        createdAt: date(account.createdAt),
      })),
      agents: agentRows,
      organizations: memberships.items
        .map((membership) => {
          const org = orgsById.get(string(membership.organizationId));
          return org ? { ...organizationRow(org), role: string(membership.role) } : undefined;
        })
        .filter((org): org is AuthConsoleOrganization & { role: string } => Boolean(org)),
    };
  }
  const actionGrant = defineGrant(
    "vitehub.auth.console.action",
    (action: AuthConsoleAction) => action,
  );
  async function authorize(input: AuthConsoleMutation, request: Request, ctx: AuthContext<Options>, actor: AppSession | null) {
    if (input.action === "impersonate" && host.actor)
      throw authConsoleError(403, "Impersonation needs the browser's app session. Start it from the Console.");
    if (!authConsoleActionNames.includes(input.action)) throw authConsoleError(403, "Action not supported.");
    const reason = await actionReason(input.action, {
      storage: storageCapability(ctx),
      request,
      session: actor,
      hasPermission: (required) => evaluatePermission(ctx, request, actor, required),
    });
    if (reason) throw authConsoleError(403, reason);
    if (input.action === "editField") {
      const field = describeAuthConsoleFields(ctx.options, policy).find((candidate) => candidate.key === input.field);
      if (!field?.edit.enabled || field.computed)
        throw authConsoleError(403, field?.edit.reason ?? "Field not editable.");
      if (input.value === null ? field.required : valueFor(input.value, field) === null)
        throw authConsoleError(400, "The value does not match the declared field type.");
      if (field.values && input.value !== null && !field.values.includes(String(input.value)))
        throw authConsoleError(400, "Choose one of the declared field values.");
    }
    if (input.action === "impersonate" && readRoles) {
      const target = await find("user", equality("id", input.userId));
      const allowed = target ? await impersonationTarget(target, request, actor) : { enabled: true };
      if (!allowed.enabled) throw authConsoleError(403, allowed.reason ?? "Action not supported.");
    }
    return actionGrant.issue(input.action);
  }
  async function mutate(input: AuthConsoleMutation, request: Request, grant: ReturnType<typeof actionGrant.issue>, actor: AppSession | null): Promise<Response> {
    if (actionGrant.consume(grant) !== input.action)
      throw authConsoleError(403, "The action grant does not match.");
    let name: string;
    let body: Row;
    switch (input.action) {
      case "ban":
        if (
          input.expiresIn !== undefined &&
          (!Number.isSafeInteger(input.expiresIn) || input.expiresIn <= 0)
        )
          throw authConsoleError(400, "Ban expiry must be a positive number of seconds.");
        name = endpoints.ban;
        body = { userId: input.userId, banReason: input.reason, banExpiresIn: input.expiresIn };
        break;
      case "editField":
        name = endpoints.editField;
        body = { userId: input.userId, data: { [input.field]: input.value } };
        break;
      case "setRole":
        name = endpoints.setRole;
        body = { userId: input.userId, role: input.role };
        break;
      case "revokeSession": {
        const session = await find("session", equality("id", input.id));
        if (!session) throw authConsoleError(404, "Session not found.");
        name = endpoints.revokeSession;
        body = { sessionToken: string(session.token) };
        break;
      }
      case "revokeConsent":
        throw authConsoleError(409, "Better Auth has no admin API to revoke this grant.");
      default:
        name = endpoints[input.action];
        body = { userId: input.userId };
    }
    const actorId = string(actor?.user.id);
    if (!actor || !actorId)
      throw authConsoleError(401, "Sign in with an app session to run this action.");
    if (host.actor && input.action === "setRole") {
      const current = await find("user", equality("id", actorId));
      if (!current || actor.session.userId !== actorId || current.email !== host.actor.email.trim().toLowerCase())
        throw authConsoleError(403, "Your app account must match your Console email to change roles.");
      if (current.banned === true)
        throw authConsoleError(403, "A banned app account cannot change roles.");
      if (current.emailVerified !== true)
        throw authConsoleError(403, "Verify your app email before changing roles from the Console.");
      if (string(current.role) !== string(actor.user.role))
        throw authConsoleError(403, "Your app role changed. Sign in to the app again before changing roles.");
    }
    const headers = await callActionHeaders(name, request, body, "Better Auth rejected the action.", input.action === "impersonate");
    return Response.json(
      {
        action: input.action,
        actor: `user:${actorId}`,
        target: "id" in input ? input.id : input.userId,
        ok: true,
      },
      { headers },
    );
  }
  async function changeSignUpMode(mode: SignUpMode, request: Request): Promise<{ mode: SignUpMode }> {
    if (mode !== "invite" && mode !== "open") throw authConsoleError(400, "Choose invite or open.");
    const ctx = await context();
    if (!ctx.options.plugins?.some((plugin) => plugin.id === signUpModePluginId))
      throw authConsoleError(409, "Auth gates sign-ups only with a database and the admin() plugin.");
    const session = await appSession(request);
    if (!session) throw authConsoleError(401, "Sign in with an app session to change sign-ups.");
    if (!(await permitted(request, permissions.setRole, session)))
      throw authConsoleError(403, "Your app session does not have this Better Auth permission.");
    await writeSignUpMode(ctx, mode);
    return { mode };
  }
  async function sessionUser(request: Request): Promise<AuthConsoleSessionUser | null> {
    const current = await appSession(request);
    if (!current) return null;
    const by = string(current.session.impersonatedBy);
    const admin = by ? await find("user", equality("id", by)) : null;
    return {
      user: { id: string(current.user.id), email: string(current.user.email) },
      impersonatedBy: by ? { id: by, email: string(admin?.email) } : null,
    };
  }
  async function stopImpersonating(request: Request): Promise<Response> {
    if (host.bearer)
      throw authConsoleError(403, "Impersonation needs the browser's app session.");
    if (!host.impersonation)
      throw authConsoleError(403, "Impersonation is off in the Console configuration.");
    const headers = await callActionHeaders("stopImpersonating", request, undefined, "Better Auth could not stop the impersonation.", true);
    return Response.json({ action: "stopImpersonating", ok: true }, { headers });
  }
  return {
    describe: (request) =>
      result(async () => {
        if (!request) return await describe();
        let acting: Request;
        try {
          acting = await actingRequest(request);
        } catch (cause) {
          if (host.actor && isAuthConsoleRequestError(cause))
            return await describe(undefined, cause.message);
          throw cause;
        }
        return await describe(acting);
      }),
    overview: () => result(overview),
    activity: (query) => result(() => activity(query)),
    users: (query) => result(() => users(query)),
    user: (id, request) => result(async () => user(id, request && (await readingRequest(request)))),
    sessions: (query) => result(() => sessions(query)),
    organizations: (query) => result(() => organizations(query)),
    organization: (id, query) => result(() => organization(id, query)),
    agents: (query) => result(() => agents(query)),
    execute: (input, request) =>
      result(async () => {
        const acting = await actingRequest(request);
        const ctx = await context();
        const actor = ctx.options.database ? await appSession(acting).catch(() => null) : null;
        return await mutate(input, acting, await authorize(input, acting, ctx, actor), actor);
      }),
    setSignUpMode: (mode, request) =>
      result(async () => changeSignUpMode(mode, await actingRequest(request))),
    stopImpersonating: (request) => result(() => stopImpersonating(request)),
    session: (request) => result(() => sessionUser(request)),
  };
}
