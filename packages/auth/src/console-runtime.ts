import type { AuthContext, BetterAuthOptions, DBAdapter, User, Where } from "better-auth";
import type { Result } from "@vite-hub/runtime";
import { authConsoleError, isAuthConsoleRequestError, result, type AuthConsoleErrorCode } from "./console-errors.ts";
import { defineGrant } from "@vite-hub/runtime/internal/grant";
import { userAgentDevice } from "@vite-hub/internal/runtime/user-agent";
import { adminClaimPluginId, adminClaimUsed, claimAdminOnce } from "./admin-claim.ts";
import { adminClaimVariable } from "./admin-claim-code.ts";
import { firstAdminPluginId } from "./first-admin.ts";
import { adminRoleFilter } from "./last-admin.ts";
import { adminRoleGrant, adminsPluginId, adminsVariable } from "./admins.ts";
import { accessPolicyPluginId } from "./access-policy.ts";
import { membersVariable } from "./members.ts";
import { authConsoleActionNames, authConsoleEventGroups } from "./console-types.ts";
import { parseAuthEventList } from "./events.ts";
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
  AuthConsoleUser,
  AuthConsoleUserDetail,
  AuthConsoleValue,
} from "./console-types.ts";

export type { AuthConsoleErrorCode } from "./console-errors.ts";
export type * from "./console-types.ts";

export interface AuthConsole {
  canAppointFirstAdmin(request: Request): Promise<Result<boolean, AuthConsoleErrorCode>>;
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
  /** End the impersonation of the request's app session and restore the administrator's session cookies. */
  stopImpersonating(request: Request): Promise<Result<Response, AuthConsoleErrorCode>>;
  /** The app session of the request's cookies, read from the database, or `null` without one. */
  session(request: Request): Promise<Result<AuthConsoleSessionUser | null, AuthConsoleErrorCode>>;
}

type ConsoleAdapter = Pick<DBAdapter, "findMany" | "findOne" | "count">;

type Row = Record<string, unknown>;
const string = (value: unknown): string => (typeof value === "string" ? value : "");
const date = (value: unknown): string => {
  const parsed =
    value instanceof Date
      ? value
      : new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : "";
};
const record = (value: unknown): Row =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const disabled = (reason: string): AuthConsoleCapability => ({ enabled: false, reason });
const policyReason = (
  policy: AuthConsolePolicy | AuthConsoleRoles | undefined,
): string | undefined =>
  policy === false
    ? "Read-only in the Auth Definition."
    : typeof policy === "object"
      ? policy.reason || "Read-only in the Auth Definition."
      : undefined;
const userSummary = (user: Row) => ({
  id: string(user.id),
  name: string(user.name),
  email: string(user.email),
  image: typeof user.image === "string" ? user.image : null,
});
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
  const options: unknown = plugins?.find((plugin) => plugin.id === adminsPluginId)?.options;
  if (!options || typeof options !== "object") return [];
  const admins: unknown = Reflect.get(options, "admins");
  const role: unknown = Reflect.get(options, "role");
  if (!Array.isArray(admins) || typeof role !== "string") return [];
  const emails = admins.filter((entry) => typeof entry === "string" && entry.includes("@")).length;
  const listed = [...admins.filter((entry) => typeof entry === "string" && !entry.includes("@")), ...(emails ? [`${emails} verified ${emails === 1 ? "email" : "emails"}`] : [])];
  return [`${adminsVariable} gives the ${role} role to ${listed.join(", ")} on sign-in.`];
}

function firstAdminAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const options: unknown = plugins?.find((plugin) => plugin.id === firstAdminPluginId)?.options;
  const role: unknown = options && typeof options === "object" ? Reflect.get(options, "role") : undefined;
  return typeof role === "string" ? [`firstUserAdmin gives the ${role} role to the first user of an empty database.`] : [];
}

function membersAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const options: unknown = plugins?.find((plugin) => plugin.id === accessPolicyPluginId)?.options;
  const members: unknown = options && typeof options === "object" ? Reflect.get(options, "members") : undefined;
  if (!Array.isArray(members) || !members.length) return [];
  const emails = members.filter((entry) => typeof entry === "string" && /^[^@]+@/.test(entry)).length;
  const listed = [...(emails ? [`${emails} ${emails === 1 ? "email" : "emails"}`] : []), ...members.filter((entry) => typeof entry === "string" && !/^[^@]+@/.test(entry))];
  return [`${membersVariable} lets only ${listed.join(", ")}, and the admins, sign up and sign in.`];
}

function adminClaimAccess(plugins: BetterAuthOptions["plugins"]): string[] {
  const options: unknown = plugins?.find((plugin) => plugin.id === adminClaimPluginId)?.options;
  const role: unknown = options && typeof options === "object" ? Reflect.get(options, "role") : undefined;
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
      !(new Date(date(session.expiresAt)).getTime() > Date.now()) || !string(session.token)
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
      .filter((row) => !row.impersonatedBy && string(row.token) && new Date(date(row.expiresAt)).getTime() > Date.now())
      .sort((left, right) => new Date(date(right.createdAt)).getTime() - new Date(date(left.createdAt)).getTime())[0];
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
  function endpoint(name: string) {
    const call: unknown = Reflect.get(auth.api, name);
    if (typeof call !== "function") return undefined;
    return call as (input: {
      headers: Headers;
      body?: Row;
      asResponse?: boolean;
      query?: Row;
    }) => Promise<unknown>;
  }
  async function call(
    name: string,
    request: Request,
    body?: Row,
    asResponse = false,
  ): Promise<unknown> {
    const run = endpoint(name);
    if (!run)
      throw authConsoleError(409, "The required Better Auth plugin endpoint is not installed.");
    return await run({ headers: request.headers, body, query: { disableRefresh: true }, asResponse });
  }
  /** The stored app session of the request, without a cookie cache read or a refresh write. */
  async function appSession(request: Request): Promise<{ session: Row; user: Row } | null> {
    const value = record(
      await endpoint("getSession")!({
        headers: request.headers,
        query: { disableCookieCache: true, disableRefresh: true },
      }),
    );
    return value.session && value.user
      ? { session: record(value.session), user: record(value.user) }
      : null;
  }
  async function permitted(request: Request, permissions: Record<string, string[]>) {
    try {
      return record(await call("userHasPermission", request, { permissions })).success === true;
    } catch {
      return false;
    }
  }
  async function features() {
    const ctx = await context();
    const ids = new Set(ctx.options.plugins?.map((plugin) => plugin.id));
    return {
      ctx,
      organization: ids.has("organization"),
      oauth: ids.has("oauth-provider"),
      mcp: ids.has("mcp"),
    };
  }
  const firstAdminKey = "console-first-admin";
  async function firstAdminRole() {
    if (!host.actor?.canAppointFirstAdmin || policyReason(policy.roles) || policyReason(policy.actions?.setRole))
      return;
    const ctx = await context();
    const plugins = ctx.options.plugins ?? [];
    if (!ctx.options.database || !plugins.some(plugin => plugin.id === "admin") ||
        plugins.some(plugin => plugin.id === adminsPluginId || plugin.id === adminClaimPluginId)) return;
    const owner = await find("user", equality("email", host.actor.email.trim().toLowerCase()));
    if (owner?.emailVerified !== true || owner.banned === true) return;
    const admin = adminPlugin(ctx.options);
    if (!admin.roles.length || admin.userIds.length || await adminClaimUsed(ctx, firstAdminKey)) return;
    if (await find("user", adminRoleFilter(admin.roles))) return;
    return adminRoleGrant(plugins, firstAdminKey).role;
  }
  /** `noSession` is why the actions are off when there is no acting request, such as no live session of the actor. */
  async function describe(request?: Request, noSession?: string): Promise<AuthConsoleDescription> {
    const { ctx, organization, oauth, mcp } = await features();
    const storage = ctx.options.database
      ? { enabled: true }
      : disabled(
          "Auth has no durable database. Configure a Better Auth database adapter to inspect stored users and sessions.",
        );
    const actions = {} as Record<AuthConsoleAction, AuthConsoleCapability>;
    const session =
      host.impersonation && request && storage.enabled
        ? await appSession(request).catch(() => null)
        : null;
    const impersonatedBy = string(session?.session.impersonatedBy);
    await Promise.all(
      authConsoleActionNames.map(async (action) => {
        let reason =
          action === "impersonate" && host.bearer
            ? "Impersonation needs the browser's app session."
            : action === "impersonate" && !host.impersonation
              ? "Impersonation is off in the Console configuration."
              : undefined;
        reason ??=
          policyReason(policy.actions?.[action]) ??
          (action === "setRole" ? policyReason(policy.roles) : undefined);
        if (!reason && !storage.enabled) reason = storage.reason;
        if (!reason && action === "revokeConsent")
          reason =
            "Better Auth has no admin endpoint to revoke one user's client grant. Deleting a consent alone does not revoke issued tokens.";
        if (!reason && action !== "revokeConsent" && !endpoint(endpoints[action]))
          reason = "Enable the Better Auth admin plugin.";
        if (!reason && action === "impersonate" && !events)
          reason = "Add events.store to defineAuth() so that impersonation is recorded.";
        if (!reason && !request) reason = noSession ?? "Sign in with an app session to run this action.";
        if (!reason && action === "impersonate" && impersonatedBy)
          reason = "This browser already impersonates a user. Stop impersonating first.";
        if (!reason && request && action !== "revokeConsent") {
          try {
            const result = record(
              await call("userHasPermission", request, { permissions: permissions[action] }),
            );
            if (result.success !== true)
              reason = "Your app session does not have this Better Auth permission.";
          } catch {
            reason = "Sign in with an app admin session to run this action.";
          }
        }
        actions[action] = reason ? disabled(reason) : { enabled: true };
      }),
    );
    const fields = describeAuthConsoleFields(ctx.options, policy).map((field) => ({
      ...field,
      edit: field.edit.enabled && !actions.editField.enabled ? actions.editField : field.edit,
    }));
    return {
      firstAdminRole: request ? await firstAdminRole() : undefined,
      access: [...(policy.access ?? []), ...membersAccess(ctx.options.plugins), ...adminsAccess(ctx.options.plugins), ...adminClaimAccess(ctx.options.plugins), ...firstAdminAccess(ctx.options.plugins)],
      actions,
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
  async function impersonationTarget(row: Row, request?: Request): Promise<AuthConsoleCapability> {
    if (host.bearer) return disabled("Impersonation needs the browser's app session.");
    const ban = new Date(date(row.banExpires) || NaN).getTime();
    if (row.banned === true && !(ban < Date.now()))
      return disabled("Better Auth does not open sessions for banned users.");
    const admin = adminPlugin((await context()).options);
    const id = string(row.id);
    const computed = readRoles ? (await rolesOf([row])).get(id) : undefined;
    if (
      (isAdmin(admin, id, string(row.role)) ||
        (computed !== undefined && isAdmin(admin, id, computed))) &&
      admin.settings.allowImpersonatingAdmins !== true &&
      !(request && (await permitted(request, { user: ["impersonate-admins"] })))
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
        ? await ctx.adapter.findMany<Row>({
            model: "user",
            where: [{ field: "id", operator: "in", value: ids }],
            select: ["id", "name"],
            limit: ids.length,
          })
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
    const [users, newUsers, activeSessions, approvedAgents, analytics, recent, weekEvents] =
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
        events ? events.aggregate(window) : null,
        activity({ limit: 8 }),
        events ? events.aggregate({ from: week.toISOString(), to: window.to }) : null,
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
      activeUsers: weekEvents?.totals.activeUsers ?? null,
      window,
      recent,
      analytics: analytics
        ? {
            days: analytics.days.map((day) => ({ day: day.day, ...counts(day) })),
            totals: counts(analytics.totals),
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
    for (let offset = 0; ; offset += 500) {
      const rows = await db.findMany<Row>({
        model,
        where,
        select: ["id", field],
        offset,
        limit: 500,
        sortBy: { field: "id", direction: "asc" },
      });
      for (const row of rows) if (typeof row[field] === "string") result.add(string(row[field]));
      if (rows.length < 500) return [...result].sort();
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
    let matches: string[] | undefined;
    if (query.search?.trim())
      matches = await ids("user", "id", [
        {
          field: "name",
          operator: "contains",
          value: query.search.trim(),
          mode: "insensitive",
          connector: "OR",
        },
        {
          field: "email",
          operator: "contains",
          value: query.search.trim(),
          mode: "insensitive",
          connector: "OR",
        },
      ]);
    if (query.filter === "admins" && readRoles) {
      const adminIds = await computedAdminIds(adminPlugin(ctx.options));
      matches = matches ? matches.filter((id) => adminIds.has(id)) : [...adminIds].sort();
    } else if (query.filter === "admins") {
      const admin = adminPlugin(ctx.options);
      const matchesRole = adminRoleFilter(admin.roles);
      const adminIds = new Set([
        ...(matchesRole.length ? await ids("user", "id", matchesRole) : []),
        ...admin.userIds,
      ]);
      matches = matches ? matches.filter((id) => adminIds.has(id)) : [...adminIds].sort();
    }
    if (query.filter === "agents") {
      const approved = oauth || mcp ? await ids("oauthConsent", "userId") : [];
      const approvedSet = new Set(approved);
      matches = matches ? matches.filter((id) => approvedSet.has(id)) : approved;
    }
    let result: AuthConsoleList<Row>;
    if (!matches) result = await list("user", query, where);
    else {
      const { offset, limit } = pagination(query);
      result = { offset, limit, total: 0, items: [] };
      for (let start = 0; start < matches.length; start += 400) {
        const batchWhere = [
          ...where,
          { field: "id", operator: "in" as const, value: matches.slice(start, start + 400) },
        ];
        const batch = await list(
          "user",
          { offset: Math.max(0, offset - result.total), limit },
          batchWhere,
        );
        result.total += batch.total;
        result.items.push(...batch.items.slice(0, limit - result.items.length));
      }
    }
    return { ...result, items: await enrichUsers(result.items) };
  }
  /** A computed role can't be filtered in the database, so this reads every user once, 500 at a time. */
  async function computedAdminIds(admin: ReturnType<typeof adminPlugin>): Promise<Set<string>> {
    const db = await adapter();
    const result = new Set<string>();
    for (let offset = 0; ; offset += 500) {
      const rows = await db.findMany<Row>({
        model: "user",
        select: [...publicUserFields, "role"],
        offset,
        limit: 500,
        sortBy: { field: "email", direction: "asc" },
      });
      for (const [id, role] of await rolesOf(rows)) if (isAdmin(admin, id, role)) result.add(id);
      if (rows.length < 500) return result;
    }
  }
  async function enrichUsers(rows: Row[]): Promise<AuthConsoleUser[]> {
    const db = await adapter();
    const fields = describeAuthConsoleFields((await context()).options, policy);
    const computed = new Map<string, Readonly<Record<string, AuthConsoleValue>>>();
    const publicUsers = rows.map(publicUser);
    const [roles] = await Promise.all([
      rolesOf(rows),
      ...Object.entries(policy.columns ?? {}).map(async ([key, column]) => {
        computed.set(key, await column.read(publicUsers));
      }),
    ]);
    return await Promise.all(
      rows.map(async (row) => {
        const userId = string(row.id);
        const [accounts, recent] = await Promise.all([
          db.findMany<Row>({
            model: "account",
            where: equality("userId", userId),
            select: ["providerId"],
            limit: 100,
          }),
          db.findMany<Row>({
            model: "session",
            where: equality("userId", userId),
            select: ["updatedAt"],
            limit: 1,
            sortBy: { field: "updatedAt", direction: "desc" },
          }),
        ]);
        return {
          ...userSummary(row),
          role: roles.get(userId) || "user",
          banned: row.banned === true,
          banReason: typeof row.banReason === "string" ? row.banReason : null,
          banExpires: date(row.banExpires) || null,
          createdAt: date(row.createdAt),
          lastActive: date(recent[0]?.updatedAt) || null,
          providers: [...new Set(accounts.map((account) => string(account.providerId)))],
          fields: Object.fromEntries(
            fields.map((field) => [
              field.key,
              valueFor(field.computed ? computed.get(field.key)?.[userId] : row[field.key], field),
            ]),
          ),
        };
      }),
    );
  }
  async function sessions(
    query: AuthConsoleQuery = {},
  ): Promise<AuthConsoleList<AuthConsoleSession>> {
    const rows = await list("session", query, [
      { field: "expiresAt", operator: "gt", value: new Date() },
      ...(query.userId ? equality("userId", query.userId) : []),
    ]);
    return {
      ...rows,
      items: await Promise.all(
        rows.items.map(async (row) => ({
          id: string(row.id),
          user: userSummary(
            (await find("user", equality("id", string(row.userId)))) ?? { id: row.userId },
          ),
          device: userAgentDevice(string(row.userAgent)),
          createdAt: date(row.createdAt),
          expiresAt: date(row.expiresAt),
          updatedAt: date(row.updatedAt),
        })),
      ),
    };
  }
  async function agents(query: AuthConsoleQuery = {}): Promise<AuthConsoleList<AuthConsoleAgent>> {
    const { oauth, mcp } = await features();
    if (!oauth && !mcp)
      throw authConsoleError(
        404,
        "Enable the OAuth provider or MCP plugin to inspect approved clients.",
      );
    const rows = await list(
      "oauthConsent",
      query,
      query.userId ? equality("userId", query.userId) : [],
    );
    return {
      ...rows,
      items: await Promise.all(
        rows.items.map(async (row) => {
          const clientId = string(row.clientId);
          const client = await find(
            oauth ? "oauthClient" : "oauthApplication",
            equality("clientId", clientId),
          );
          return {
            id: string(row.id),
            clientId,
            name: string(client?.name) || clientId,
            user: userSummary(
              (await find("user", equality("id", string(row.userId)))) ?? { id: row.userId },
            ),
            scopes: Array.isArray(row.scopes)
              ? row.scopes.filter((value): value is string => typeof value === "string")
              : string(row.scopes).split(/[ ,]+/).filter(Boolean),
            createdAt: date(row.createdAt),
            lastUsed: date(row.lastUsedAt) || null,
          };
        }),
      ),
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
    if (!(await features()).organization)
      throw authConsoleError(404, "Enable the Better Auth organization plugin.");
    const rows = await list("organization", query);
    return { ...rows, items: rows.items.map(organizationRow) };
  }
  async function organization(
    id: string,
    query: AuthConsoleQuery = {},
  ): Promise<AuthConsoleOrganizationDetail> {
    if (!(await features()).organization)
      throw authConsoleError(404, "Enable the Better Auth organization plugin.");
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
    return {
      ...organizationRow(row),
      membersTotal: members.total,
      invitationsTotal: invitations.total,
      members: await Promise.all(
        members.items.map(async (member) => ({
          id: string(member.id),
          role: string(member.role),
          user: userSummary(
            (await find("user", equality("id", string(member.userId)))) ?? { id: member.userId },
          ),
        })),
      ),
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
    const [enriched, sessionRows, accounts, agentRows, memberships, target] = await Promise.all([
      enrichUsers([row]),
      sessions({ userId: id }),
      list("account", { limit: 100 }, equality("userId", id)),
      oauth || mcp ? agents({ userId: id }) : { items: [], total: 0, offset: 0, limit: 25 },
      organization
        ? list("member", { limit: 100 }, equality("userId", id))
        : { items: [], total: 0 },
      host.impersonation ? impersonationTarget(row, request) : undefined,
    ]);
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
      organizations: (
        await Promise.all(
          memberships.items.map(async (membership) => {
            const org = await find(
              "organization",
              equality("id", string(membership.organizationId)),
            );
            return org ? { ...organizationRow(org), role: string(membership.role) } : undefined;
          }),
        )
      ).filter((org): org is AuthConsoleOrganization & { role: string } => Boolean(org)),
    };
  }
  const actionGrant = defineGrant(
    "vitehub.auth.console.action",
    (action: AuthConsoleAction) => action,
  );
  async function authorize(input: AuthConsoleMutation, request: Request) {
    if (input.action === "impersonate" && host.actor)
      throw authConsoleError(403, "Impersonation needs the browser's app session. Start it from the Console.");
    const description = await describe(request);
    if (input.action === "setRole" && input.firstAdmin) {
      if (!description.firstAdminRole || input.role !== description.firstAdminRole)
        throw authConsoleError(403, "First admin setup is unavailable for this account or app.");
      return actionGrant.issue(input.action);
    }
    if (!description.actions[input.action]?.enabled)
      throw authConsoleError(
        403,
        description.actions[input.action]?.reason ?? "Action not supported.",
      );
    if (input.action === "editField") {
      const field = description.fields.find((field) => field.key === input.field);
      if (!field?.edit.enabled || field.computed)
        throw authConsoleError(403, field?.edit.reason ?? "Field not editable.");
      if (input.value === null ? field.required : valueFor(input.value, field) === null)
        throw authConsoleError(400, "The value does not match the declared field type.");
      if (field.values && input.value !== null && !field.values.includes(String(input.value)))
        throw authConsoleError(400, "Choose one of the declared field values.");
    }
    if (input.action === "impersonate" && readRoles) {
      const target = await find("user", equality("id", input.userId));
      const allowed = target ? await impersonationTarget(target, request) : { enabled: true };
      if (!allowed.enabled)
        throw authConsoleError(403, allowed.reason ?? "Action not supported.");
    }
    return actionGrant.issue(input.action);
  }
  async function mutate(
    input: AuthConsoleMutation,
    request: Request,
    grant: ReturnType<typeof actionGrant.issue>,
  ): Promise<Response> {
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
    const actor = await appSession(request);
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
    if (input.action === "setRole" && input.firstAdmin) {
      const ctx = await context();
      const target = await find("user", equality("id", input.userId));
      if (!target || target.banned === true || target.emailVerified !== true)
        throw authConsoleError(403, "Choose a verified app user who is not banned.");
      const grant = adminRoleGrant(ctx.options.plugins ?? [], firstAdminKey);
      const event = {
        id: crypto.randomUUID(), time: new Date().toISOString(), type: "user.role_changed",
        actor: `user:${actorId}`, userId: input.userId, metadata: { role: grant.role, method: "console-first-admin" },
      } as const;
      if (!await claimAdminOnce(ctx, firstAdminKey, input.userId, grant, JSON.stringify(event)))
        throw authConsoleError(409, "The first admin was already appointed.");
      try {
        await events?.append(event);
      } catch {
        ctx.logger.warn("AUTH_EVENT_WRITE_FAILED: First admin saved, but Activity could not record the change.");
      }
      return Response.json({ action: input.action, actor: event.actor, target: input.userId, ok: true }, { headers: { "cache-control": "no-store" } });
    }
    const result = await call(name, request, body, true);
    if (!(result instanceof Response))
      throw authConsoleError(502, "Better Auth returned an invalid action response.");
    if (!result.ok) {
      const failure = record(await result.json().catch(() => ({})));
      throw authConsoleError(
        result.status,
        string(failure.message) || "Better Auth rejected the action.",
      );
    }
    const headers = new Headers({ "cache-control": "no-store" });
    if (input.action === "impersonate")
      for (const cookie of result.headers.getSetCookie()) headers.append("set-cookie", cookie);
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
    const response = await call("stopImpersonating", request, undefined, true);
    if (!(response instanceof Response))
      throw authConsoleError(502, "Better Auth returned an invalid action response.");
    if (!response.ok) {
      const failure = record(await response.json().catch(() => ({})));
      throw authConsoleError(
        response.status,
        string(failure.message) || "Better Auth could not stop the impersonation.",
      );
    }
    const headers = new Headers({ "cache-control": "no-store" });
    for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
    return Response.json({ action: "stopImpersonating", ok: true }, { headers });
  }
  return {
    canAppointFirstAdmin: (request) =>
      result(async () => Boolean(await firstAdminRole() && await readingRequest(request))),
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
        return await mutate(input, acting, await authorize(input, acting));
      }),
    stopImpersonating: (request) => result(() => stopImpersonating(request)),
    session: (request) => result(() => sessionUser(request)),
  };
}

async function signedSessionToken(secret: string, token: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(token)));
  return encodeURIComponent(`${token}.${btoa(String.fromCharCode(...signature))}`);
}
