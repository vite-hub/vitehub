import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { oauthProvider } from "@better-auth/oauth-provider";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { admin, customSession, jwt } from "better-auth/plugins";
import { drizzle as drizzleSqlite } from "drizzle-orm/node-sqlite";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it, vi } from "vitest";
import { createAuthConsole, describeAuthConsoleFields } from "../src/console-runtime.ts";
import { getAuthForDefinition } from "../src/internal/server.ts";
import { createAuthSqliteSchema } from "../src/schema-sqlite.ts";
import { createSignUpModePlugin, readSignUpMode, writeSignUpMode } from "../src/sign-up-mode.ts";
import { defineFixedAuth } from "./fixed-auth.ts";
import { fixture } from "./fixtures/console.ts";
import { cookieHeader, managedSqlite, memoryTables, signUpRequest, unwrap as data } from "./support/http.ts";

describe("Auth Console with real Better Auth plugins", () => {
  it("binds bearer Auth changes to their user's live session and keeps impersonation session-only", async () => {
    const { auth, db, operator, member } = await fixture();
    const session = db.session.find((session) => session.userId === operator.id)!;
    const bearer = { user: { id: operator.id }, sessionId: String(session.id) };
    const api = createAuthConsole(auth, {}, undefined, { bearer, impersonation: true });
    const request = new Request(operator.request.url);
    expect((await data(api.describe(request))).actions.ban.enabled).toBe(true);
    expect((await data(api.describe(request))).actions.impersonate.enabled).toBe(false);
    expect((await api.execute({ action: "impersonate", userId: member.id }, request))[0]?.code).toBe("AUTH_CONSOLE_FORBIDDEN");
    expect((await api.stopImpersonating(operator.request))[0]?.code).toBe("AUTH_CONSOLE_FORBIDDEN");
    for (const invalid of [
      { user: bearer.user },
      { user: { id: member.id }, sessionId: bearer.sessionId },
    ]) {
      const denied = createAuthConsole(auth, {}, undefined, { bearer: invalid });
      const [error] = await denied.execute({ action: "ban", userId: member.id }, operator.request);
      expect(error?.code).toBe("AUTH_CONSOLE_FORBIDDEN");
    }
    session.expiresAt = new Date(0);
    expect((await api.execute({ action: "ban", userId: member.id }, operator.request))[0]?.code).toBe("AUTH_CONSOLE_FORBIDDEN");
    expect(db.user.find((user) => user.id === member.id)?.banned).toBeFalsy();
  });

  it("lists safe fields, linked providers, active sessions, organizations and consents", async () => {
    const { api, auth, db, operator, member, read } = await fixture();
    const ctx = await auth.$context;
    await ctx.adapter.create({
      model: "organization",
      data: { id: "org-1", name: "Studio", slug: "studio", createdAt: new Date() },
      forceAllowId: true,
    });
    await ctx.adapter.create({
      model: "member",
      data: { organizationId: "org-1", userId: member.id, role: "member", createdAt: new Date() },
    });
    await ctx.adapter.create({
      model: "oauthClient",
      data: {
        clientId: "client-1",
        name: "Local agent",
        redirectUris: ["http://localhost/callback"],
        clientSecret: "client-secret-never-send",
        createdAt: new Date(),
      },
    });
    await ctx.adapter.create({
      model: "oauthConsent",
      data: {
        clientId: "client-1",
        userId: member.id,
        scopes: ["openid", "profile"],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    db.user.find((user) => user.id === member.id)!.internalNote = "private-never-send";
    const users = await data(api.users({ search: "ADA", limit: 1 }));
    expect(users.total).toBe(1);
    expect(users.items[0]).toMatchObject({
      id: member.id,
      providers: ["credential"],
      fields: { plan: "free", projects: 7 },
    });
    expect(read).toHaveBeenCalledOnce();
    const details = await data(api.user(member.id));
    expect(details.organizations[0]).toMatchObject({ name: "Studio", role: "member" });
    expect(details.agents.items[0]).toMatchObject({
      name: "Local agent",
      scopes: ["openid", "profile"],
      lastUsed: null,
    });
    expect((await data(api.users({ filter: "agents" }))).items.map((user) => user.id)).toEqual([
      member.id,
    ]);
    const serialized = JSON.stringify({
      users,
      details,
      sessions: await data(api.sessions()),
      description: await data(api.describe(operator.request)),
    });
    for (const forbidden of [
      "private-never-send",
      "client-secret-never-send",
      ...db.session.map((session) => session.token),
      ...db.account.map((account) => account.password),
    ])
      expect(serialized).not.toContain(String(forbidden));
    expect((await data(api.describe(operator.request))).pages).toEqual([
      "overview",
      "users",
      "sessions",
      "organizations",
      "agents",
      "activity",
    ]);
  });

  it("runs field updates, session revocation, ban and unban through Better Auth and its hooks", async () => {
    const { api, auth, db, operator, member, updated } = await fixture();
    const edited = await data(
      api.execute(
        { action: "editField", userId: member.id, field: "plan", value: "pro" },
        operator.request,
      ),
    );
    expect(await edited.json()).toMatchObject({
      actor: `user:${operator.id}`,
      action: "editField",
    });
    expect(db.user.find((user) => user.id === member.id)?.plan).toBe("pro");
    expect(updated).toHaveBeenCalled();
    const sessionId = (await data(api.sessions({ userId: member.id }))).items[0]!.id;
    await data(api.execute({ action: "revokeSession", id: sessionId }, operator.request));
    expect(
      await auth.api.getSession({
        headers: member.request.headers,
        query: { disableCookieCache: true },
      }),
    ).toBeNull();
    await data(
      api.execute(
        { action: "ban", userId: member.id, reason: "Fixture ban", expiresIn: 3600 },
        operator.request,
      ),
    );
    expect(db.user.find((user) => user.id === member.id)).toMatchObject({
      banned: true,
      banReason: "Fixture ban",
    });
    expect((await data(api.users({ filter: "banned" }))).total).toBe(1);
    await data(api.execute({ action: "unban", userId: member.id }, operator.request));
    expect(db.user.find((user) => user.id === member.id)?.banned).toBe(false);
  });

  it("fails closed for missing plugins, missing permissions, invalid field values and app policy", async () => {
    const { api, auth, member, operator } = await fixture();
    await expect(
      data(api.execute({ action: "ban", userId: operator.id }, member.request)),
    ).rejects.toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    await expect(
      data(
        api.execute(
          { action: "editField", userId: member.id, field: "plan", value: "other" },
          operator.request,
        ),
      ),
    ).rejects.toMatchObject({ code: "AUTH_CONSOLE_INVALID_REQUEST" });
    await expect(
      data(
        api.execute(
          { action: "editField", userId: member.id, field: "role", value: "admin" },
          operator.request,
        ),
      ),
    ).rejects.toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    const readOnly = createAuthConsole(auth, {
      roles: { editable: false, reason: "Roles come from the directory." },
      actions: { ban: false },
    });
    expect((await data(readOnly.describe(operator.request))).actions.setRole).toEqual({
      enabled: false,
      reason: "Roles come from the directory.",
    });
    await expect(
      data(readOnly.execute({ action: "ban", userId: member.id }, operator.request)),
    ).rejects.toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    const emptyReason = createAuthConsole(auth, { roles: { editable: false, reason: "" } });
    expect((await data(emptyReason.describe(operator.request))).actions.setRole.enabled).toBe(
      false,
    );
    const withoutAdmin = await fixture({ admin: false });
    expect(
      (await data(withoutAdmin.api.describe(withoutAdmin.operator.request))).actions.ban,
    ).toEqual({ enabled: false, reason: "Enable the Better Auth admin plugin." });
    expect((await data(api.describe(operator.request))).actions.revokeConsent.enabled).toBe(false);
  });

  it("lists users without admin(), and finds no admins and no banned users without querying their columns", async () => {
    const { api, member, operator } = await fixture({ admin: false });
    const all = await data(api.users());
    expect(all.items.map((user) => [user.id, user.role, user.banned])).toEqual(
      [[operator.id, "user", false], [member.id, "user", false]].sort(([left], [right]) => String(left).localeCompare(String(right))),
    );
    for (const filter of ["admins", "banned"] as const)
      expect(await data(api.users({ filter }))).toMatchObject({ total: 0, items: [] });
    expect((await data(api.user(member.id))).user).toMatchObject({ id: member.id, role: "user", banned: false });
  });

  it("edits numeric, boolean, date and array fields through Better Auth", async () => {
    const { api, member, operator } = await fixture();
    const values = {
      quota: 12,
      enabled: true,
      joined: "2026-10-25T10:00:00.000Z",
      tags: ["member", "early"],
    };
    for (const [field, value] of Object.entries(values))
      await data(
        api.execute({ action: "editField", userId: member.id, field, value }, operator.request),
      );
    const detail = await data(api.user(member.id));
    expect(detail.user.fields).toMatchObject(values);
  });

  it("matches exact admin roles and ignores role names that only contain admin", async () => {
    const { api, db, operator, member } = await fixture();
    db.user.find((user) => user.id === member.id)!.role = "superadmin";
    expect((await data(api.users({ filter: "admins" }))).items.map((user) => user.id)).toEqual([
      operator.id,
    ]);
    db.user.find((user) => user.id === member.id)!.role = "user,admin";
    expect(
      (await data(api.users({ filter: "admins", search: "ada" }))).items.map((user) => user.id),
    ).toEqual([member.id]);
  });

  it("shows and filters roles that the app computes, without writing them to the database", async () => {
    const { auth, db, operator, member } = await fixture();
    const read = vi.fn((users: readonly { id: string; email: string }[]) =>
      Object.fromEntries(
        users.map((user) => [user.id, user.email === "ada@example.com" ? "admin" : "user"]),
      ),
    );
    const inspect = createAuthConsole(auth, {
      roles: { editable: false, reason: "Admins come from ADMIN_EMAILS.", read },
    });
    const listed = await data(inspect.users());
    expect(Object.fromEntries(listed.items.map((user) => [user.id, user.role]))).toEqual({
      [operator.id]: "user",
      [member.id]: "admin",
    });
    expect(read).toHaveBeenCalledOnce();
    expect((await data(inspect.user(member.id))).user.role).toBe("admin");
    expect((await data(inspect.users({ filter: "admins" }))).items.map((user) => user.id)).toEqual([
      member.id,
    ]);
    expect((await data(inspect.users({ filter: "admins", search: "operator" }))).total).toBe(0);
    expect((await data(inspect.describe(operator.request))).actions.setRole).toEqual({
      enabled: false,
      reason: "Admins come from ADMIN_EMAILS.",
    });
    expect(db.user.find((user) => user.id === member.id)?.role).toBe("user");
    expect(db.user.find((user) => user.id === operator.id)?.role).toBe("admin");
  });

  it.each(["memory", "mongodb"])("filters computed admins across multiple %s batches", async (adapter) => {
    const { auth, db } = await fixture();
    const createdAt = new Date();
    for (let index = 0; index < 1100; index++)
      db.user.push({
        id: `bulk-${String(index).padStart(4, "0")}`,
        name: "Synthetic",
        email: `person${index}@example.com`,
        role: "user",
        createdAt,
        updatedAt: createdAt,
      });
    const ctx = await auth.$context;
    const read = vi.fn((users: readonly { id: string; email: string }[]) =>
      Object.fromEntries(
        users.map((user) => [user.id, /^person\d*7@/.test(user.email) ? "admin" : null]),
      ),
    );
    const inspect = createAuthConsole({
      api: auth.api,
      $context: Promise.resolve({
        ...ctx,
        adapter: {
          ...ctx.adapter,
          findMany<T>(query: Parameters<typeof ctx.adapter.findMany>[0]) {
            if (adapter !== "mongodb" || query.model !== "user" || query.where)
              return ctx.adapter.findMany<T>(query);
            db.user.reverse();
            return ctx.adapter.findMany<T>({
              ...query,
              sortBy: query.sortBy?.field === "id" ? undefined : query.sortBy,
            });
          },
        },
      }),
    }, {
      roles: {
        editable: false,
        reason: "Computed.",
        read,
      },
    });
    const page = await data(inspect.users({ filter: "admins", offset: 100, limit: 25 }));
    expect(page.total).toBe(111);
    expect(page.items).toHaveLength(11);
    expect(page.items.every((user) => user.role === "admin")).toBe(true);
    const scannedIds = read.mock.calls.slice(0, 3).flatMap(([users]) => users.map((user) => user.id));
    expect(scannedIds.sort()).toEqual(db.user.map((user) => user.id).sort());
  });

  it("returns safe typed errors for provider failures", async () => {
    const { auth } = await fixture();
    const inspect = createAuthConsole(auth, {
      columns: {
        broken: {
          label: "Broken",
          type: "number",
          read: () => {
            throw new Error("private-provider-detail");
          },
        },
      },
    });
    const [error, value] = await inspect.users();
    expect(value).toBeUndefined();
    expect(error?.code).toBe("AUTH_CONSOLE_PROVIDER_FAILED");
    expect(JSON.stringify(error)).not.toContain("private-provider-detail");
  });

  it("paginates thousands of users without duplicates and keeps name/email search filters correct", async () => {
    const { api, db } = await fixture();
    const createdAt = new Date();
    for (let index = 0; index < 1100; index++)
      db.user.push({
        id: `bulk-${String(index).padStart(4, "0")}`,
        name: "Synthetic",
        email: `person${index}@example.com`,
        role: "user",
        banned: index % 2 === 0,
        createdAt,
        updatedAt: createdAt,
      });
    const a = await data(api.users({ search: "person", filter: "banned", offset: 390, limit: 25 }));
    const b = await data(api.users({ search: "person", filter: "banned", offset: 415, limit: 25 }));
    expect(a.total).toBe(550);
    expect(a.items).toHaveLength(25);
    expect(b.items).toHaveLength(25);
    expect(new Set([...a.items, ...b.items].map((user) => user.id)).size).toBe(50);
    expect(a.items.every((user) => user.banned)).toBe(true);
  });

  it("batches console list and detail lookups in chunks of at most 90 parameters", async () => {
    const { auth, db } = await fixture();
    const now = Date.now();
    const future = new Date(now + 86_400_000);
    for (let i = 0; i < 105; i++) {
      const id = `batched-${String(i).padStart(3, "0")}`;
      db.user.push({
        id,
        name: `Person ${i}`,
        email: `batched${i}@example.com`,
        emailVerified: true,
        role: "user",
        createdAt: new Date(now - i * 1000),
        updatedAt: new Date(now - i * 1000),
      });
      db.account.push({
        id: `b-acc-${i}`,
        userId: id,
        accountId: id,
        providerId: i % 2 === 0 ? "credential" : "github",
        createdAt: new Date(now),
        updatedAt: new Date(now),
      });
      if (i < 95) {
        db.session.push(
          {
            id: `b-sess-old-${String(i).padStart(3, "0")}`,
            userId: id,
            token: `tok-old-${i}`,
            userAgent: "Mozilla/5.0",
            expiresAt: future,
            createdAt: new Date(now - 60_000),
            updatedAt: new Date(now - 60_000),
          },
          {
            id: `b-sess-new-${String(i).padStart(3, "0")}`,
            userId: id,
            token: `tok-new-${i}`,
            userAgent: "Mozilla/5.0",
            expiresAt: future,
            createdAt: new Date(now - 1000),
            updatedAt: new Date(now - 1000),
          },
        );
        db.oauthClient.push({
          id: `b-oc-${i}`,
          clientId: `b-client-${String(i).padStart(3, "0")}`,
          name: `Agent ${i}`,
          redirectUris: ["http://127.0.0.1/cb"],
          createdAt: new Date(now),
          updatedAt: new Date(now),
        });
        db.oauthConsent.push({
          id: `b-cons-${String(i).padStart(3, "0")}`,
          clientId: `b-client-${String(i).padStart(3, "0")}`,
          userId: id,
          scopes: ["openid"],
          createdAt: new Date(now),
          updatedAt: new Date(now),
        });
        db.organization.push({
          id: `b-org-${String(i).padStart(3, "0")}`,
          name: `Org ${i}`,
          slug: `b-org-${i}`,
          createdAt: new Date(now),
        });
        db.member.push({
          id: `b-mem-u0-${String(i).padStart(3, "0")}`,
          organizationId: `b-org-${String(i).padStart(3, "0")}`,
          userId: "batched-000",
          role: "owner",
          createdAt: new Date(now),
        });
        if (i > 0) {
          db.member.push({
            id: `b-mem-o0-${String(i).padStart(3, "0")}`,
            organizationId: "b-org-000",
            userId: id,
            role: "member",
            createdAt: new Date(now),
          });
        }
      }
    }

    const ctx = await auth.$context;
    let queries = 0;
    let maxInParams = 0;
    const inspect = (where: ReadonlyArray<{ operator?: string; value?: unknown }> | undefined) => {
      for (const clause of where ?? []) {
        if (clause.operator === "in" && Array.isArray(clause.value))
          maxInParams = Math.max(maxInParams, clause.value.length);
      }
    };
    const countedApi = createAuthConsole({
      api: auth.api,
      $context: Promise.resolve({
        ...ctx,
        adapter: {
          ...ctx.adapter,
          count: (input) => {
            queries++;
            inspect(input.where);
            return ctx.adapter.count(input);
          },
          findOne: (input) => {
            queries++;
            inspect(input.where);
            return ctx.adapter.findOne(input);
          },
          findMany: (input) => {
            queries++;
            inspect(input.where);
            return ctx.adapter.findMany(input);
          },
        },
      }),
    });

    const reset = () => {
      queries = 0;
      maxInParams = 0;
    };

    reset();
    const usersPage = await data(countedApi.users({ limit: 100 }));
    expect(usersPage.items).toHaveLength(100);
    expect(maxInParams).toBeLessThanOrEqual(90);
    expect(queries).toBeLessThanOrEqual(8);
    const firstBatched = usersPage.items.find((entry) => entry.id === "batched-000");
    expect(firstBatched?.providers).toEqual(["credential"]);
    expect(firstBatched?.lastActive).toBe(new Date(now - 1000).toISOString());

    reset();
    const filtered = await data(countedApi.users({ search: "batched", offset: 85, limit: 15 }));
    expect(filtered.total).toBe(105);
    expect(filtered.items).toHaveLength(15);
    expect(maxInParams).toBeLessThanOrEqual(90);

    reset();
    const sessionsPage = await data(countedApi.sessions({ limit: 100 }));
    expect(sessionsPage.items).toHaveLength(100);
    expect(maxInParams).toBeLessThanOrEqual(90);
    expect(queries).toBeLessThanOrEqual(5);

    reset();
    const agentsPage = await data(countedApi.agents({ limit: 100 }));
    expect(agentsPage.items).toHaveLength(95);
    expect(agentsPage.items[0]?.name).toBe("Agent 0");
    expect(maxInParams).toBeLessThanOrEqual(90);
    expect(queries).toBeLessThanOrEqual(8);

    reset();
    const orgDetail = await data(countedApi.organization("b-org-000", { limit: 100 }));
    expect(orgDetail.members).toHaveLength(95);
    expect(maxInParams).toBeLessThanOrEqual(90);
    expect(queries).toBeLessThanOrEqual(8);

    reset();
    const userDetail = await data(countedApi.user("batched-000"));
    expect(userDetail.organizations).toHaveLength(95);
    expect(maxInParams).toBeLessThanOrEqual(90);
    expect(queries).toBeLessThanOrEqual(14);
  });

  it("reads a live admin session once across all console permissions", async () => {
    const origin = "http://localhost:3000";
    const db = memoryTables();
    const auth = getAuthForDefinition(defineFixedAuth({
      emailAndPassword: { enabled: true },
      plugins: [admin()],
      database: memoryAdapter(db),
      secret: "vitehub-console-session-budget-abcdefghijklmnopqrstuvwxyz",
      baseURL: origin,
    }));
    const ctx = await auth.$context;
    await writeSignUpMode(ctx, "open");
    const response = await auth.handler(signUpRequest(origin));
    expect(response.status).toBe(200);
    db.user[0]!.role = "admin";
    const reads = vi.spyOn(ctx.adapter, "findOne");
    const request = new Request(origin, { headers: { cookie: cookieHeader(response), origin } });
    const description = await data(createAuthConsole(auth).describe(request));
    expect(description.actions.ban.enabled).toBe(true);
    expect(description.signUps?.edit.enabled).toBe(true);
    expect(reads.mock.calls.filter(([input]) => input.model === "session")).toHaveLength(1);
    reads.mockRestore();
  });

  it("short-circuits unauthenticated and expired sessions in describe() without repeated session lookups", async () => {
    const { api, auth, db, operator } = await fixture();
    const ctx = await auth.$context;
    let sessionReads = 0;
    const originalFindOne = ctx.adapter.findOne.bind(ctx.adapter);
    ctx.adapter.findOne = <T>(input: Parameters<typeof ctx.adapter.findOne>[0]) => {
      if (input.model === "session") sessionReads++;
      return originalFindOne<T>(input);
    };

    const anonymous = new Request(operator.request.url, { method: "POST" });
    const anonDesc = await data(api.describe(anonymous));
    expect(anonDesc.actions.ban).toEqual({
      enabled: false,
      reason: "Sign in with an app admin session to run this action.",
    });
    expect(anonDesc.actions.setRole.enabled).toBe(false);
    expect(anonDesc.signUps?.edit).toEqual({
      enabled: false,
      reason: "Your app session does not have this Better Auth permission.",
    });
    expect(sessionReads).toBe(0);

    const operatorSession = db.session.find((entry) => entry.userId === operator.id)!;
    operatorSession.expiresAt = new Date(0);
    sessionReads = 0;
    const expiredDesc = await data(api.describe(operator.request));
    expect(expiredDesc.actions.ban).toEqual({
      enabled: false,
      reason: "Sign in with an app admin session to run this action.",
    });
    expect(expiredDesc.signUps?.edit).toEqual({
      enabled: false,
      reason: "Your app session does not have this Better Auth permission.",
    });
    expect(sessionReads).toBeLessThanOrEqual(1);
  });

  it("denies sign-up changes when an after hook presents a member as an admin", async () => {
    const origin = "http://localhost:3000";
    const auth = betterAuth({
      database: memoryAdapter(memoryTables()),
      secret: "vitehub-console-hook-permissions-abcdefghijklmnopqrstuvwxyz",
      baseURL: origin,
      emailAndPassword: { enabled: true },
      plugins: [admin(), createSignUpModePlugin([], [])],
      hooks: {
        after: createAuthMiddleware(async (ctx) => {
          if (ctx.path !== "/get-session") return;
          const current = ctx.context.session;
          if (current) return ctx.json({ ...current, user: { ...current.user, role: "admin" } });
        }),
      },
    });
    const context = await auth.$context;
    await writeSignUpMode(context, "open");
    const response = await auth.handler(signUpRequest(origin));
    expect(response.status).toBe(200);
    const headers = new Headers({ cookie: cookieHeader(response), origin });
    expect(await auth.api.getSession({ headers })).toMatchObject({ user: { role: "admin" } });
    const api = createAuthConsole(auth);
    const request = new Request(origin, { headers });
    expect((await data(api.describe(request))).signUps?.edit.enabled).toBe(false);
    expect((await api.setSignUpMode("invite", request))[0]?.code).toBe("AUTH_CONSOLE_FORBIDDEN");
    expect(await readSignUpMode(context)).toBe("open");
  });

  it.each(["custom session", "dynamic host"])("checks the stored role with request headers for a %s", async (scenario) => {
    const dynamic = scenario === "dynamic host";
    const db = memoryTables();
    const auth = betterAuth({
      database: memoryAdapter(db),
      secret: "vitehub-console-permissions-abcdefghijklmnopqrstuvwxyz",
      baseURL: dynamic ? { allowedHosts: ["localhost:3000"], protocol: "http" } : "http://localhost:3000",
      emailAndPassword: { enabled: true },
      plugins: dynamic ? [admin()] : [admin(), customSession(async ({ session, user }) => ({ session, user: { ...user, role: "admin" } }))],
    });
    const origin = "http://localhost:3000";
    const headers = new Headers({ host: "localhost:3000", origin });
    const response = await auth.api.signUpEmail({
      headers,
      asResponse: true,
      body: { name: "User", email: "user@example.com", password: "example-password" },
    });
    expect(response.status).toBe(200);
    if (dynamic) db.user[0]!.role = "admin";
    headers.set("cookie", cookieHeader(response));
    const request = new Request(origin, { headers });
    const description = await data(createAuthConsole(auth).describe(request));
    expect(description.actions.ban.enabled).toBe(dynamic);
  });

  it("preserves adminUserIds permissions when the operator has no role string, and denies missing roles otherwise", async () => {
    const origin = "http://localhost:3000";
    const db = memoryTables();
    const adminUserId = "designated-admin-user";
    const definition = defineFixedAuth({
      emailAndPassword: { enabled: true },
      plugins: [admin({ adminUserIds: [adminUserId] })],
      database: memoryAdapter(db),
      secret: "vitehub-auth-console-admin-ids-secret-abcdefghijklmnopqrstuvwxyz",
      baseURL: origin,
    });
    const auth = getAuthForDefinition(definition);
    await writeSignUpMode(await auth.$context, "open");
    const signup = async (name: string, email: string) => {
      const response = await auth.handler(signUpRequest(origin, { name, email }));
      expect(response.status).toBe(200);
      const cookie = cookieHeader(response);
      const body = (await response.json()) as { user: { id: string } };
      return {
        id: body.user.id,
        request: new Request(`${origin}/_vitehub/auth/manage`, {
          method: "POST",
          headers: { cookie, origin },
        }),
      };
    };
    const listed = await signup("Listed Admin", "listed@example.com");
    const plain = await signup("Plain User", "plain@example.com");
    const listedRow = db.user.find((entry) => entry.id === listed.id)!;
    listedRow.id = adminUserId;
    listedRow.role = "";
    for (const session of db.session) if (session.userId === listed.id) session.userId = adminUserId;
    for (const account of db.account) if (account.userId === listed.id) account.userId = adminUserId;
    db.user.find((entry) => entry.id === plain.id)!.role = "";

    const api = createAuthConsole(auth);
    const plainDesc = await data(api.describe(plain.request));
    expect(plainDesc.actions.ban).toEqual({
      enabled: false,
      reason: "Your app session does not have this Better Auth permission.",
    });
    expect(plainDesc.signUps?.edit.enabled).toBe(false);
    await expect(
      data(api.execute({ action: "ban", userId: adminUserId }, plain.request)),
    ).rejects.toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });

    const listedDesc = await data(api.describe(listed.request));
    expect(listedDesc.actions.ban).toEqual({ enabled: true });
    expect(listedDesc.actions.setRole).toEqual({ enabled: true });
    expect(listedDesc.signUps?.edit).toEqual({ enabled: true });
    const banRes = await data(api.execute({ action: "ban", userId: plain.id }, listed.request));
    expect(await banRes.json()).toMatchObject({ action: "ban", actor: `user:${adminUserId}`, ok: true });
  });

  it("keeps users({ search }) fast and consistent with filter='admins' and filter='all'", async () => {
    const { auth, db, operator } = await fixture();
    const now = new Date();
    for (let index = 0; index < 120; index++) {
      db.user.push({
        id: `search-${String(index).padStart(3, "0")}`,
        name: index % 2 === 0 ? `Alice ${index}` : `Bob ${index}`,
        email: `match-${index}@example.com`,
        role: index % 10 === 0 ? "admin" : "user",
        createdAt: now,
        updatedAt: now,
      });
    }
    const ctx = await auth.$context;
    let userQueries = 0;
    const countedApi = createAuthConsole({
      api: auth.api,
      $context: Promise.resolve({
        ...ctx,
        adapter: {
          ...ctx.adapter,
          findMany: (input) => {
            if (input.model === "user") userQueries++;
            return ctx.adapter.findMany(input);
          },
          count: (input) => {
            if (input.model === "user") userQueries++;
            return ctx.adapter.count(input);
          },
        },
      }),
    });

    const plain = await data(countedApi.users({ search: "match-", offset: 10, limit: 25 }));
    expect(plain.total).toBe(120);
    expect(plain.items).toHaveLength(25);
    expect(plain.items[0]?.id).toBe("search-010");
    expect(userQueries).toBe(2);

    const explicitAll = await data(countedApi.users({ search: "match-", filter: "all", offset: 10, limit: 25 }));
    expect(explicitAll.total).toBe(plain.total);
    expect(explicitAll.items.map((entry) => entry.id)).toEqual(plain.items.map((entry) => entry.id));

    const adminsOnly = await data(countedApi.users({ search: "match-", filter: "admins", limit: 25 }));
    expect(adminsOnly.total).toBe(12);
    expect(adminsOnly.items.every((entry) => entry.role === "admin")).toBe(true);
    expect(adminsOnly.items.map((entry) => entry.id)).not.toContain(operator.id);
  });

  it("keyset-paginates ids() and computedAdminIds() on SQLite without OFFSET, while keeping OR search accurate", async () => {
    const sqlite = managedSqlite();
    const schema = createAuthSqliteSchema({ plugins: ["admin"] });
    for (const table of Object.values(schema)) {
      const config = getTableConfig(table);
      const cols = config.columns.map(
        (c) => `"${c.name}" ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.notNull ? " NOT NULL" : ""}${c.isUnique ? " UNIQUE" : ""}`,
      );
      sqlite.exec(`CREATE TABLE "${config.name}" (${cols.join(", ")})`);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    sqlite.exec("BEGIN");
    const insUser = sqlite.prepare(
      `INSERT INTO "user" ("id", "name", "email", "email_verified", "role", "banned", "created_at", "updated_at") VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
    );
    const insConsent = sqlite.prepare(
      `INSERT INTO "oauth_consent" ("id", "client_id", "user_id", "scopes", "created_at", "updated_at") VALUES (?, 'c1', ?, 'openid', ?, ?)`,
    );
    for (let i = 0; i < 1150; i++) {
      const prefix = i % 2 === 0 ? "User" : "user";
      const id = `${prefix}_${String(i).padStart(4, "0")}`;
      const email = `${prefix.toLowerCase()}_${String(i).padStart(4, "0")}@example.com`;
      insUser.run(id, `Person ${i}`, email, "user", i % 10 === 0 ? 1 : 0, nowSec, nowSec);
      insConsent.run(`Consent_${String(i).padStart(4, "0")}`, id, nowSec, nowSec);
    }
    sqlite.exec("COMMIT");

    const queries: string[] = [];
    const rawPrepare = sqlite.prepare.bind(sqlite);
    sqlite.prepare = ((query: string) => {
      queries.push(query);
      return rawPrepare(query);
    }) as typeof sqlite.prepare;

    const db = drizzleSqlite({ client: sqlite });
    const auth = betterAuth({
      database: drizzleAdapter(db, { provider: "sqlite", schema }),
      secret: "keyset-test-secret-123456789012345678901234567890",
      baseURL: "http://localhost:3000",
      plugins: [admin(), jwt(), oauthProvider({ loginPage: "/login", consentPage: "/consent" })],
    });

    const api = createAuthConsole(auth, {});
    queries.length = 0;
    const agents = await data(api.users({ filter: "agents", limit: 25 }));
    expect(agents.total).toBe(1150);
    expect(agents.items).toHaveLength(25);
    const consentQueries = queries.filter((q) => /FROM "oauth_consent"/i.test(q));
    expect(consentQueries.length).toBeGreaterThanOrEqual(3);
    expect(consentQueries.every((q) => !/\bOFFSET\b/i.test(q))).toBe(true);
    expect(consentQueries.filter((q) => /"id" > \?/i.test(q)).length).toBe(consentQueries.length - 1);

    const seenIds = new Set<string>();
    const computedApi = createAuthConsole(auth, {
      roles: {
        editable: false,
        reason: "Computed",
        read: (users) => {
          for (const u of users) seenIds.add(u.id);
          return Object.fromEntries(users.map((u) => [u.id, u.email.endsWith("00@example.com") ? "admin" : "user"]));
        },
      },
    });
    queries.length = 0;
    const computed = await data(computedApi.users({ filter: "admins", limit: 25 }));
    expect(computed.total).toBe(12);
    expect(seenIds.size).toBe(1150);
    const scanQueries = queries.filter((q) => /FROM "user".*ORDER BY "user"\."email"/i.test(q));
    expect(scanQueries.length).toBe(3);
    expect(scanQueries.every((q) => !/\bOFFSET\b/i.test(q))).toBe(true);
    expect(scanQueries.filter((q) => /"email" > \?/i.test(q)).length).toBe(2);

    const searched = await data(api.users({ search: "user_01", filter: "banned", limit: 25 }));
    expect(searched.total).toBe(10);
    expect(searched.items.every((u) => u.banned)).toBe(true);
  });

  it("still fetches all providers in user(id) when the user has more than 100 accounts", async () => {
    const { api, db, member } = await fixture();
    const now = new Date();
    for (let index = 0; index < 104; index++) {
      db.account.push({
        id: `extra-acc-${String(index).padStart(3, "0")}`,
        userId: member.id,
        accountId: `acct-${index}`,
        providerId: index === 103 ? "github" : "credential",
        createdAt: now,
        updatedAt: now,
      });
    }
    const detail = await data(api.user(member.id));
    expect(detail.accountsTotal).toBe(105);
    expect(detail.accounts).toHaveLength(100);
    expect(detail.user.providers.sort()).toEqual(["credential", "github"]);
  });
});

it("infers field controls from Better Auth and rejects computed column collisions", () => {
  const options = {
    user: {
      additionalFields: {
        count: { type: "number" as const },
        enabled: { type: "boolean" as const },
        joined: { type: "date" as const },
        hidden: { type: "string" as const, returned: false },
        plan: { type: ["free", "pro"] as ("free" | "pro")[] },
      },
    },
  };
  const fields = describeAuthConsoleFields(options, { fields: { plan: { editable: true } } });
  expect(fields.map((field) => [field.key, field.type])).toEqual([
    ["count", "number"],
    ["enabled", "boolean"],
    ["joined", "date"],
    ["plan", "string"],
  ]);
  expect(fields.find((field) => field.key === "plan")).toMatchObject({
    values: ["free", "pro"],
    edit: { enabled: true },
  });
  expect(() =>
    describeAuthConsoleFields(options, {
      columns: { plan: { label: "Plan", type: "number", read: () => ({}) } },
    }),
  ).toThrow("conflicts");
});
