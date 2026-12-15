import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthConsole, type AuthConsoleHostOptions } from "../../auth/src/console-runtime.ts";
import { consoleTestKey, signedRpcRequest } from "./support/console-signature.ts";
import { fixture } from "../../auth/test/fixtures/console.ts";
import { consoleEventsFixture } from "../../auth/test/fixtures/console-events.ts";
import { authConsoleActionOperations, authConsoleReadOperations } from "../src/console/runtime/auth-operations.ts";
import { canAppointFirstAdmin } from "../../auth/src/server.ts";
import { installConsoleAccess } from "../src/console/runtime/server/access.ts";
import { installConsoleSections } from "../src/console/runtime/server/sections.ts";
import { memoryProjectStorage } from "../src/console/runtime/client/projects.ts";
import { startConsoleProjects } from "../src/console/runtime/client/project-session.ts";
import { changeAuthConsole, readAuthConsole } from "../src/console/runtime/client/auth-management.ts";
import { installViteHubConsoleOperations } from "./support/console-operations.ts";
import { handleConsoleRpcRequest } from "./support/console-rpc.ts";
import { operationRpcBody, operationRpcFetch, operationRpcRequest, operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"

const state = vi.hoisted(() => ({ inspect: undefined as unknown, signed: undefined as ((host: AuthConsoleHostOptions) => unknown) | undefined }));
vi.mock("@vite-hub/auth/server", () => import("../../auth/src/server.ts"));
vi.mock("../../auth/src/internal/server.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth/src/internal/server.ts")>()),
  getAuthConsoleForRequest: (_request: Request, _event: unknown, host: AuthConsoleHostOptions) => state.signed?.(host) ?? state.inspect,
}));
afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.access"));
  state.inspect = undefined;
  state.signed = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const headers = {
  "content-type": "application/json",
  "x-vitehub-console": "1",
  origin: "http://localhost:3000",
};

async function call(command: Record<string, unknown>, extra: Record<string, string> = {}): Promise<Response> {
  const { action, activity, operation, query, ...fields } = command;
  const name = typeof operation === "string"
    ? authConsoleReadOperations[operation as keyof typeof authConsoleReadOperations]
    : authConsoleActionOperations[action as keyof typeof authConsoleActionOperations];
  const input = { ...fields, ...Object(query), ...Object(activity) };
  return await handleConsoleRpcRequest(new Request("http://localhost:3000/_vitehub/rpc", {
    method: "POST",
    body: operationRpcBody(name, input),
    headers: { ...headers, ...extra },
  }));
}

async function value(response: Promise<Response>): Promise<unknown> {
  const body: unknown = await operationRpcResponseResult(await response);
  expect(body).toMatchObject({ ok: true });
  return Reflect.get(Object(body), "value");
}

beforeEach(async () => {
  await installViteHubConsoleOperations();
});

describe("Auth Console operations", () => {
  it("lets a verified Console owner appoint the first admin once and records the app actor", async () => {
    const app = await consoleEventsFixture({ operatorRole: "user" });
    try {
      const link = await consoleTestKey("FIRST");
      for (const [key, value] of Object.entries(link.env)) vi.stubEnv(key, value);
      installConsoleSections("auth-first", ["auth"]);
      installConsoleAccess({ mode: "token" });
      state.signed = host => createAuthConsole(app.auth, {}, app.store, host);
      const send = async (options: { teamRole?: string; verified?: boolean; read?: boolean; role?: string; describe?: boolean; confirmed?: boolean; firstAdmin?: boolean } = {}) =>
        handleConsoleRpcRequest(await signedRpcRequest({
          caller: {
            via: "console",
            team: { id: "team", role: options.teamRole ?? "owner" },
            user: { id: "owner", email: "operator@example.com", emailVerified: options.verified === false ? undefined : true },
            ...(options.read ? { sections: ["auth:read"] } : {}),
            ...(options.describe ? {} : { surface: "mcp" as const, confirmed: options.confirmed === false ? undefined : true as const }),
          },
          input: options.describe ? {} : { userId: app.member.id, role: options.role ?? "admin", ...(options.firstAdmin === false ? {} : { firstAdmin: true }) },
          operation: options.describe ? "auth.describe" : "auth.set-role",
          key: link.key,
        }));
      const db = app.database.sqlite;
      expect((await send()).status).toBe(403);
      db.prepare("UPDATE user SET emailVerified = 1 WHERE id = ?").run(app.operator.id);
      expect((await send()).status).toBe(403);
      db.prepare("UPDATE user SET emailVerified = 1 WHERE id = ?").run(app.member.id);
      expect((await send({ confirmed: false })).status).toBe(409);
      expect((await send({ read: true })).status).toBe(403);
      expect((await send({ verified: false })).status).toBe(403);
      expect((await send({ teamRole: "admin" })).status).toBe(403);
      expect((await send({ role: "user" })).status).toBe(403);
      expect((await send({ firstAdmin: false })).status).toBe(403);
      db.prepare("UPDATE user SET role = 'editor,admin' WHERE id = ?").run(app.member.id);
      expect((await send()).status).toBe(403);
      db.prepare("UPDATE user SET role = 'user', banned = 1 WHERE id = ?").run(app.member.id);
      expect((await send()).status).toBe(403);
      db.prepare("UPDATE user SET banned = 0 WHERE id = ?").run(app.member.id);
      state.signed = host => createAuthConsole(app.auth, { roles: false }, app.store, host);
      expect((await send()).status).toBe(403);
      state.signed = host => createAuthConsole(app.auth, {}, app.store, host);
      installConsoleAccess({
        mode: "token",
        authorize: async context => await canAppointFirstAdmin(context) ? { sections: ["auth"] } : false,
      });
      expect((await send({ describe: true, teamRole: "admin" })).status).toBe(403);
      expect((await send({ describe: true, verified: false })).status).toBe(403);
      db.exec("SAVEPOINT no_session");
      db.prepare("DELETE FROM session WHERE userId = ?").run(app.operator.id);
      expect((await send({ describe: true })).status).toBe(403);
      db.exec("ROLLBACK TO no_session; RELEASE no_session");
      expect(await value(send({ describe: true }))).toMatchObject({ firstAdminRole: "admin" });
      const attempts = await Promise.all([send(), send()]);
      expect(attempts.filter(response => response.ok)).toHaveLength(1);
      expect(await value(Promise.resolve(attempts.find(response => response.ok)!))).toMatchObject({
        action: "setRole", actor: `user:${app.operator.id}`, target: app.member.id, ok: true,
      });
      expect(db.prepare("SELECT role FROM user WHERE id = ?").get(app.member.id)).toMatchObject({ role: "admin" });
      expect((await app.store.list({ type: "user.role_changed" })).events).toMatchObject([
        { actor: `user:${app.operator.id}`, userId: app.member.id, metadata: { role: "admin" } },
      ]);
      expect((await send({ describe: true })).status).toBe(403);
      db.prepare("UPDATE user SET role = 'user' WHERE id = ?").run(app.member.id);
      expect((await send()).status).toBe(403);
    } finally {
      app.database.sqlite.close();
    }
  });

  it("changes an app role through confirmed MCP calls with the app actor's permissions", async () => {
    const { auth, db, operator, member } = await fixture();
    const link = await consoleTestKey("AUTH");
    for (const [key, value] of Object.entries(link.env)) vi.stubEnv(key, value);
    installConsoleSections("auth-mcp", ["auth"]);
    installConsoleAccess({ mode: "token" });
    state.signed = host => createAuthConsole(auth, {}, undefined, host);
    const user = { id: "console-user", email: "operator@example.com" };
    const change = async (role: string, options: { confirmed?: true; emailVerified?: true; sections?: string[] } = {}) => {
      const { confirmed, emailVerified, sections } = options;
      return handleConsoleRpcRequest(await signedRpcRequest({
        caller: { via: "console", surface: "mcp", user: { ...user, emailVerified }, confirmed, sections },
        input: { userId: member.id, role },
        operation: "auth.set-role",
        key: link.key,
      }));
    };
    const approved = { confirmed: true, emailVerified: true } as const;
    expect((await change("admin", { emailVerified: true })).status).toBe(409);
    expect((await change("admin", { ...approved, sections: ["auth:read"] })).status).toBe(403);
    expect((await change("admin", { confirmed: true })).status).toBe(403);
    const actor = db.user.find(row => row.id === operator.id)!;
    const targetRole = () => db.user.find(row => row.id === member.id)?.role;
    expect((await change("admin", approved)).status).toBe(403);
    actor.emailVerified = true;
    actor.banned = true;
    expect((await change("admin", approved)).status).toBe(403);
    actor.banned = false;
    actor.role = "user";
    expect((await change("admin", approved)).status).toBe(403);
    expect(targetRole()).not.toBe("admin");
    actor.role = "admin";
    expect(await value(change("admin", approved))).toMatchObject({ actor: `user:${operator.id}`, target: member.id, ok: true });
    expect(targetRole()).toBe("admin");
    expect(await value(change("user", approved))).toMatchObject({ ok: true });
    expect(targetRole()).toBe("user");
    state.signed = host => createAuthConsole(auth, { roles: false }, undefined, host);
    expect((await change("admin", approved)).status).toBe(403);
    expect(targetRole()).toBe("user");
  });

  it("rejects read and write access outside the auth section before opening Better Auth", async () => {
    installConsoleSections("auth-route-denied", ["auth"]);
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["kv"] }) });
    for (const body of [
      { operation: "users" },
      { operation: "overview" },
      { operation: "activity" },
      { action: "ban", userId: "target" },
    ])
      expect((await call(body)).status).toBe(403);
  });

  it("returns real recorded events through the guarded Overview and Activity operations", async () => {
    const app = await consoleEventsFixture();
    try {
      state.inspect = app.api;
      installConsoleSections("auth-route-events", ["auth"]);
      installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["auth"] }) });
      const signedIn = (body: Record<string, unknown>) => call(body, { cookie: app.operator.cookie });
      expect(
        (
          await app.request("sign-in/email", {
            email: "ada@example.com",
            password: "passwordpassword",
          })
        ).status,
      ).toBe(200);
      expect(
        (await signedIn({ action: "ban", userId: app.member.id, reason: "private-ban-reason" })).status,
      ).toBe(200);
      const overview = await signedIn({ operation: "overview" });
      expect(overview.headers.get("cache-control")).toBe("no-store");
      expect(await value(Promise.resolve(overview))).toMatchObject({
        users: 2,
        activeUsers: 2,
        analytics: { totals: { signUps: 2, signIns: 3 } },
        recent: {
          events: expect.arrayContaining([
            expect.objectContaining({ type: "user.signed_up" }),
            expect.objectContaining({ type: "user.signed_in" }),
            expect.objectContaining({ type: "user.banned" }),
          ]),
        },
      });
      expect(await value(signedIn({
        operation: "activity",
        activity: { group: "admin", userId: app.member.id },
      }))).toMatchObject({
        enabled: true,
        events: expect.arrayContaining([
          expect.objectContaining({
            type: "user.banned",
            actor: { id: app.operator.id, name: "Operator", available: true },
            subject: { id: app.member.id, name: "Ada Lovelace", available: true },
          }),
        ]),
      });
      for (const activity of [{ group: "unknown" }, { cursor: "%" }, { limit: 201 }])
        expect((await signedIn({ operation: "activity", activity })).status).toBe(400);
      installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["kv"] }) });
      for (const operation of ["overview", "activity"])
        expect((await signedIn({ operation })).status).toBe(403);
    } finally {
      app.database.sqlite.close();
    }
  });

  it("runs the real operations with a Better Auth database, admin, and organization plugins", async () => {
    const { api, db: database, operator, member } = await fixture();
    state.inspect = api;
    installConsoleSections("auth-route-real", ["auth"]);
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["auth"] }) });
    const request = (body: Record<string, unknown>) => call(body, { cookie: operator.request.headers.get("cookie")! });
    expect(await value(call({ operation: "users" }, { origin: "https://localhost:3000", "sec-fetch-site": "same-origin" }))).toMatchObject({ total: 2 });
    for (const rejected of [
      { origin: "null", "sec-fetch-site": "same-origin" } as Record<string, string>,
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://outside.example" },
    ]) {
      await expect(call({ operation: "users" }, rejected)).resolves.toMatchObject({ status: 403 });
    }
    expect(await value(request({ operation: "users" }))).toMatchObject({ total: 2 });
    expect(await value(request({ action: "editField", userId: member.id, field: "plan", value: "pro" }))).toMatchObject({ action: "editField", ok: true });
    expect(database.user.find((user) => user.id === member.id)?.plan).toBe("pro");
    const sessionId = database.session.find((session) => session.userId === member.id)!.id;
    expect((await request({ action: "revokeSession", id: sessionId })).status).toBe(200);
    expect(database.session.some((session) => session.id === sessionId)).toBe(false);
    expect((await request({ action: "ban", userId: member.id, reason: "Route fixture" })).status).toBe(200);
    expect(database.user.find((user) => user.id === member.id)?.banned).toBe(true);
  });

});

describe("Auth Console client", () => {
  beforeEach(() => {
    const projects = startConsoleProjects({
      base: "", home: "/", mode: "account", navigate: vi.fn(),
      pageOrigin: "https://console.example.com", storage: memoryProjectStorage(),
    });
    projects.current.value = { id: "p 1", url: "https://app.example.com" };
  });

  it("reads and changes Auth through operations, and opens impersonation through the Console in a new tab", async () => {
    const sent: Array<{ body: unknown; path: string }> = [];
    vi.stubGlobal("fetch", operationRpcFetch(async (input: string, init?: RequestInit) => {
      if (input.startsWith("/api/")) {
        sent.push({ body: JSON.parse(String(init?.body)), path: input });
        return Response.json({ url: `https://app.example.com/_vitehub/site?intent=${sent.length}`, expiresAt: "2026-11-11T00:01:00.000Z" }, { status: 201 });
      }
      const body = operationRpcRequest(init?.body);
      sent.push({ body, path: input });
      return Response.json({ ok: true, value: { total: 0 } });
    }));
    const opened: string[] = [];
    const tab = { opener: {} as unknown, location: { replace: (url: string) => opened.push(url) }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    await readAuthConsole("users", { query: { limit: 25, search: "ada" } });
    await readAuthConsole("organization", { id: "org", query: { offset: 25 } });
    await changeAuthConsole({ action: "revokeSessions", userId: "u1" });
    await changeAuthConsole({ action: "impersonate", userId: "u1" });
    await changeAuthConsole({ action: "stopImpersonating" });
    expect(sent).toEqual([
      { body: { input: { limit: 25, search: "ada" }, operation: "auth.users" }, path: "/_vitehub/rpc" },
      { body: { input: { id: "org", offset: 25 }, operation: "auth.organization" }, path: "/_vitehub/rpc" },
      { body: { input: { userId: "u1" }, operation: "auth.revoke-sessions" }, path: "/_vitehub/rpc" },
      { body: { kind: "impersonate", target: { action: "start", userId: "u1" } }, path: "/api/projects/p%201/site/open" },
      { body: { kind: "impersonate", target: { action: "stop" } }, path: "/api/projects/p%201/site/open" },
    ]);
    expect(opened).toEqual(["https://app.example.com/_vitehub/site?intent=4", "https://app.example.com/_vitehub/site?intent=5"]);
    expect(tab.opener).toBeNull();
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("closes the new tab when the app refuses the impersonation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, code: "CONSOLE_ACCESS_DENIED", message: "No.", status: 403 }, { status: 403 })));
    const tab = { opener: {} as unknown, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    await expect(changeAuthConsole({ action: "impersonate", userId: "u1" })).rejects.toThrow();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });
});
