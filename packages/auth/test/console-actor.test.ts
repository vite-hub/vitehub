import { admin } from "better-auth/plugins";
import { adminAc, defaultStatements } from "better-auth/plugins/admin/access";
import { createAccessControl } from "better-auth/plugins/access";
import type { SecondaryStorage } from "better-auth";
import { afterEach, describe, expect, it } from "vitest";
import { createAuthConsole } from "../src/console-runtime.ts";
import { consoleEventsFixture } from "./fixtures/console-events.ts";

const origin = "http://localhost:5173";
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function app(options?: Parameters<typeof consoleEventsFixture>[0]) {
  const fixture = await consoleEventsFixture(options);
  closers.push(() => fixture.database.sqlite.close());
  return fixture;
}

const signedCall = () => new Request(`${origin}/_vitehub/rpc/project.get`, { method: "POST", headers: { origin: "https://console.vitehub.dev" } });

function sessionStorage() {
  const cache = new Map<string, string>();
  const secondaryStorage: SecondaryStorage = {
    get: async (key) => cache.get(key) ?? null,
    set: async (key, value) => { cache.set(key, value); },
    delete: async (key) => { cache.delete(key); },
    getAndDelete: async (key) => {
      const value = cache.get(key) ?? null;
      cache.delete(key);
      return value;
    },
    increment: async (key) => {
      const value = Number(cache.get(key) ?? 0) + 1;
      cache.set(key, String(value));
      return value;
    },
  };
  return { cache, secondaryStorage };
}

describe("Auth changes for a signed Console person", () => {
  it("runs as the app user with the same email, with that user's live session, and records that actor", async () => {
    const fixture = await app();
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "Operator@Example.com" } });
    const [describeError, description] = await api.describe(signedCall());
    expect(describeError).toBeUndefined();
    expect(description?.actions.ban).toEqual({ enabled: true });
    const [error, response] = await api.execute({ action: "ban", userId: fixture.member.id, reason: "Console" }, signedCall());
    expect(error).toBeUndefined();
    expect(await response?.json()).toEqual({ action: "ban", actor: `user:${fixture.operator.id}`, ok: true, target: fixture.member.id });
    expect((await fixture.store.list({ type: "user.banned" })).events).toEqual([expect.objectContaining({ actor: `user:${fixture.operator.id}`, userId: fixture.member.id })]);
    expect(response?.headers.get("set-cookie")).toBeNull();
  });

  it("refuses changes for a person without an app account, with the reason on every action", async () => {
    const fixture = await app();
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "stranger@example.com" } });
    const [, description] = await api.describe(signedCall());
    expect(description?.actions.ban).toEqual({ enabled: false, reason: expect.stringContaining("No app user has the email of your Console account, stranger@example.com") });
    const [error] = await api.execute({ action: "ban", userId: fixture.member.id }, signedCall());
    expect(error).toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    expect(error).toMatchObject({ message: expect.stringContaining("No app user") });
  });

  it("refuses changes when the app account has no live session", async () => {
    const fixture = await app();
    fixture.database.sqlite.prepare("DELETE FROM session WHERE userId = ?").run(fixture.operator.id);
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "operator@example.com" } });
    const [error] = await api.execute({ action: "ban", userId: fixture.member.id }, signedCall());
    expect(error).toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    expect(error).toMatchObject({ message: expect.stringContaining("Sign in to the app as operator@example.com") });
  });

  it("does not renew the actor's session, whose cookie the caller never gets", async () => {
    const fixture = await app();
    const expiresAt = Date.now() + 5 * 24 * 60 * 60 * 1000;
    fixture.database.sqlite.prepare("UPDATE session SET expiresAt = ? WHERE userId = ?").run(expiresAt, fixture.operator.id);
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "operator@example.com" } });
    const [error] = await api.execute({ action: "ban", userId: fixture.member.id }, signedCall());
    expect(error).toBeUndefined();
    const row = fixture.database.sqlite.prepare("SELECT expiresAt FROM session WHERE userId = ?").get(fixture.operator.id) as { expiresAt: number | string };
    expect(new Date(row.expiresAt).getTime()).toBe(expiresAt);
  });

  it("keeps Better Auth's permissions: a person whose app account is not an admin cannot ban", async () => {
    const fixture = await app();
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "ada@example.com" } });
    const [, description] = await api.describe(signedCall());
    expect(description?.actions.ban.enabled).toBe(false);
    const [error] = await api.execute({ action: "ban", userId: fixture.operator.id }, signedCall());
    expect(error).toMatchObject({ code: "AUTH_CONSOLE_FORBIDDEN" });
    expect((await fixture.store.list({ type: "user.banned" })).events).toEqual([]);
  });

  it("finds the actor's session in secondaryStorage, where Better Auth keeps sessions by default", async () => {
    const { cache, secondaryStorage } = sessionStorage();
    const fixture = await app({ secondaryStorage });
    expect((await fixture.request("sign-in/email", { email: "operator@example.com", password: "passwordpassword" })).status).toBe(200);
    expect([...cache.keys()].some((key) => key.startsWith("active-sessions-"))).toBe(true);
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "operator@example.com" } });
    const [describeError, description] = await api.describe(signedCall());
    expect(describeError).toBeUndefined();
    expect(description?.actions.ban, JSON.stringify(description?.actions.ban)).toEqual({ enabled: true });
    const [error, response] = await api.execute({ action: "ban", userId: fixture.member.id }, signedCall());
    expect(error?.cause ?? error).toBeUndefined();
    expect(await response?.json()).toMatchObject({ action: "ban", actor: `user:${fixture.operator.id}`, ok: true });
  });

  it("checks the current actor account before changing roles with a stored session", async () => {
    const { secondaryStorage } = sessionStorage();
    const fixture = await app({ secondaryStorage });
    const { sqlite } = fixture.database;
    const verification = sqlite.prepare("UPDATE user SET emailVerified = ? WHERE id = ?");
    const ban = sqlite.prepare("UPDATE user SET banned = ? WHERE id = ?");
    verification.run(1, fixture.operator.id);
    expect((await fixture.request("sign-in/email", { email: "operator@example.com", password: "passwordpassword" })).status).toBe(200);
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "Operator@Example.com" } });
    const changeRole = () => api.execute({ action: "setRole", userId: fixture.member.id, role: "admin" }, signedCall());

    verification.run(0, fixture.operator.id);
    expect((await changeRole())[0]).toMatchObject({ message: expect.stringContaining("Verify your app email") });
    verification.run(1, fixture.operator.id);
    ban.run(1, fixture.operator.id);
    expect((await changeRole())[0]).toMatchObject({ message: expect.stringContaining("banned app account") });
    ban.run(0, fixture.operator.id);
    const role = sqlite.prepare("UPDATE user SET role = ? WHERE id = ?");
    role.run("user", fixture.operator.id);
    expect((await changeRole())[0]).toMatchObject({ message: expect.stringContaining("Your app role changed") });
    expect(sqlite.prepare("SELECT role FROM user WHERE id = ?").get(fixture.member.id)).toMatchObject({ role: "user" });
    role.run("admin", fixture.operator.id);
    const [error, response] = await changeRole();
    expect(error).toBeUndefined();
    expect(await response?.json()).toMatchObject({ action: "setRole", actor: `user:${fixture.operator.id}`, ok: true });
  });

  it("checks an impersonation target with the actor's session, as describe() does", async () => {
    const statements = { ...defaultStatements, user: [...defaultStatements.user, "impersonate-admins"] } as const;
    const ac = createAccessControl(statements);
    const superadmin = ac.newRole({ ...adminAc.statements, user: [...adminAc.statements.user, "impersonate-admins"] });
    const fixture = await app({ plugins: [admin({ ac, roles: { superadmin, user: ac.newRole({}) }, adminRoles: ["superadmin"] })], operatorRole: "superadmin" });
    fixture.database.sqlite.prepare("UPDATE user SET role = 'superadmin' WHERE id = ?").run(fixture.member.id);
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "operator@example.com" }, impersonation: true });
    const [, description] = await api.describe(signedCall());
    expect(description?.actions.impersonate).toEqual({ enabled: true });
    const [error, detail] = await api.user(fixture.member.id, signedCall());
    expect(error).toBeUndefined();
    expect(detail?.impersonation).toEqual({ enabled: true });
    const stranger = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "stranger@example.com" }, impersonation: true });
    const [, refused] = await stranger.user(fixture.member.id, signedCall());
    expect(refused?.impersonation).toMatchObject({ enabled: false });
  });

  it("says why when the app keeps sessions only in cookies", async () => {
    const context = { adapter: {}, options: {}, internalAdapter: { listSessions: async () => [] } };
    const api = createAuthConsole({ api: {}, $context: Promise.resolve(context) } as unknown as Parameters<typeof createAuthConsole>[0], {}, undefined, { actor: { email: "operator@example.com" } });
    const [error] = await api.execute({ action: "ban", userId: "user-2" }, signedCall());
    expect(error).toMatchObject({ code: "AUTH_CONSOLE_UNAVAILABLE" });
    expect(error).toMatchObject({ message: expect.stringContaining("keeps sessions only in cookies") });
    const [, description] = await api.describe(signedCall());
    expect(description?.actions.ban).toMatchObject({ enabled: false });
  });

  it("never starts an impersonation from a signed call", async () => {
    const fixture = await app();
    const api = createAuthConsole(fixture.auth, {}, fixture.store, { actor: { email: "operator@example.com" }, impersonation: true });
    const [error] = await api.execute({ action: "impersonate", userId: fixture.member.id }, signedCall());
    expect(error).toMatchObject({ message: expect.stringContaining("browser's app session") });
    expect((await fixture.store.list({ type: "impersonation.started" })).events).toEqual([]);
  });
});

describe("the app session", () => {
  it("reads the app session of the request and who impersonates in it", async () => {
    const fixture = await app();
    const api = createAuthConsole(fixture.auth, {}, fixture.store);
    const request = (cookie: string) => new Request(`${origin}/_vitehub/rpc/project.get`, { headers: { cookie } });
    expect(await api.session(request(""))).toEqual([undefined, null]);
    expect(await api.session(request(fixture.operator.cookie))).toEqual([undefined, {
      user: { id: fixture.operator.id, email: "operator@example.com" },
      impersonatedBy: null,
    }]);
  });
});
