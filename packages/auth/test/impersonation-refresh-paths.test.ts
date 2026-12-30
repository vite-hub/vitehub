import { openSignUps } from "./open-sign-ups.ts"
import { getMigrations } from "better-auth/db/migration";
import { admin, bearer } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import type { AuthDefinitionOptions } from "../src/types.ts";
import { createBetterAuthOptions, getAuthForDefinition } from "../src/internal/server.ts";
import { defineFixedAuth } from "./fixed-auth.ts"
import { authRequest, cookieHeader, managedEventDatabase, memoryStorage, signUpRequest } from "./support/http.ts";

const origin = "http://localhost:5173";

type Setup = Pick<AuthDefinitionOptions, "session" | "databaseHooks"> & { secondaryStorage?: boolean };

async function impersonating(setup: Setup = {}) {
  const database = managedEventDatabase();
  const definition = defineFixedAuth({
    emailAndPassword: { enabled: true },
    plugins: [admin(), bearer()],
    session: setup.session,
    databaseHooks: setup.databaseHooks,
    database: database.sqlite,
    secondaryStorage: setup.secondaryStorage ? memoryStorage().storage : undefined,
    secret: "impersonation-refresh-paths-secret-abcdefghijklmnopqrstuvwxyz",
    baseURL: origin,
  });
  await (await getMigrations(createBetterAuthOptions(definition))).runMigrations();
  const auth = getAuthForDefinition(definition);
  await openSignUps(auth);
  const request = (path: string, init: { method?: string; cookie?: string; authorization?: string; body?: object } = {}) =>
    auth.handler(authRequest(origin, path, init.body, {
      cookie: init.cookie ?? "",
      ...(init.authorization ? { authorization: init.authorization } : {}),
    }));
  const signUp = async (name: string) => {
    const response = await auth.handler(signUpRequest(origin, { name, email: `${name.toLowerCase()}@example.com` }));
    const { user } = (await response.json()) as { user: { id: string } };
    return user.id;
  };
  const operatorId = await signUp("Operator");
  database.sqlite.prepare("UPDATE user SET role = 'admin' WHERE id = ?").run(operatorId);
  const operator = cookieHeader(
    await request("sign-in/email", { method: "POST", body: { email: "operator@example.com", password: "passwordpassword" } }),
  );
  const memberId = await signUp("Member");
  const started = await request("admin/impersonate-user", { method: "POST", cookie: operator, body: { userId: memberId } });
  expect(started.status).toBe(200);
  const browser = cookieHeader(operator, started);
  const tokenOnly = browser
    .split("; ")
    .filter((pair) => pair.startsWith("better-auth.session_token="))
    .join("; ");
  const expiresAt = async () => {
    const current = await auth.api.getSession({
      headers: new Headers({ cookie: tokenOnly }),
      query: { disableCookieCache: true, disableRefresh: true },
    });
    expect(current?.user.id).toBe(memberId);
    return new Date(current!.session.expiresAt).getTime();
  };
  return { request, tokenOnly, bearer: `Bearer ${started.headers.get("set-auth-token")}`, expiresAt };
}

describe("impersonation expiry across Better Auth refresh paths", () => {
  it("keeps the expiry for a bearer client", async () => {
    const { request, bearer: authorization, expiresAt } = await impersonating();
    const before = await expiresAt();
    expect((await request("get-session", { authorization })).status).toBe(200);
    expect(await expiresAt()).toBe(before);
  });

  it("keeps the expiry when another endpoint resolves the session", async () => {
    const { request, tokenOnly, expiresAt } = await impersonating();
    const before = await expiresAt();
    expect((await request("list-sessions", { cookie: tokenOnly })).status).toBe(200);
    expect(await expiresAt()).toBe(before);
  });

  it("keeps the expiry for a deferred refresh", async () => {
    const { request, tokenOnly, expiresAt } = await impersonating({ session: { deferSessionRefresh: true } });
    const before = await expiresAt();
    expect((await request("get-session", { method: "POST", cookie: tokenOnly, body: {} })).status).toBe(200);
    expect(await expiresAt()).toBe(before);
  });

  it("keeps the expiry of a session in secondary storage", async () => {
    const { request, tokenOnly, expiresAt } = await impersonating({ secondaryStorage: true });
    const before = await expiresAt();
    expect((await request("get-session", { cookie: tokenOnly })).status).toBe(200);
    expect(await expiresAt()).toBe(before);
  });

  it("keeps the expiry when the app has a session update hook that returns the update", async () => {
    const { request, tokenOnly, expiresAt } = await impersonating({
      databaseHooks: { session: { update: { before: async (data) => ({ data: { ...data } }) } } },
    });
    const before = await expiresAt();
    expect((await request("get-session", { cookie: tokenOnly })).status).toBe(200);
    expect(await expiresAt()).toBe(before);
  });
});
