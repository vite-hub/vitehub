import { runInNewContext } from "node:vm";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { crossRealmValue, hostileJson, propertyRuns } from "../../internal/test-utils/property.ts";
import { createEnvAuthenticator } from "../src/auth.ts";
import { createEnvBridge } from "../src/bridge.ts";
import { agentEnvAccess } from "./agent-access.ts";
import { agentTokenContext } from "./helpers.ts";

import type { EnvAccessContext, EnvAccessScope, EnvActor, EnvGrant, EnvPermission } from "../src/bridge.ts";

const permissions: readonly EnvPermission[] = ["inspect", "preview", "replace", "use"];
const keys = ["github", "stripe"] as const;
const actors: readonly EnvActor[] = [
  { kind: "user", id: "ada" },
  { kind: "user", id: "bob" },
  { kind: "agent", id: "review" },
  { kind: "agent", id: "ada" },
  { kind: "service", id: "ada" },
];

type Outcome = "allowed" | "ENV_BRIDGE_DENIED" | "ENV_BRIDGE_OPERATION_FAILED";
type Caller = { name: string; context: EnvAccessContext; actor: EnvActor; scope?: EnvAccessScope };

async function userContext(id: string): Promise<EnvAccessContext> {
  const context = await createEnvAuthenticator({ getSession: async () => ({ user: { id } }), isAdmin: () => false })(new Request("https://example.com"));
  if (!context) throw new Error("Expected a user context.");
  return context;
}

const scopeArb: fc.Arbitrary<EnvAccessScope> = fc.array(
  fc.record({ key: fc.constantFrom(...keys), permissions: fc.subarray([...permissions]) }),
  { maxLength: 3 },
);

const callers: Caller[] = [
  { name: "user ada", context: await userContext("ada"), actor: actors[0]! },
  { name: "user bob", context: await userContext("bob"), actor: actors[1]! },
  { name: "agent runtime review", context: agentEnvAccess({ name: "review" }), actor: actors[2]! },
];

const callerArb: fc.Arbitrary<Caller> = fc.oneof(
  fc.constantFrom(...callers),
  scopeArb.map((scope) => ({ name: "agent token review", scope, actor: actors[2]!, context: undefined as never })),
);

async function resolve(caller: Caller): Promise<Caller> {
  return caller.scope ? { ...caller, context: await agentTokenContext("review", caller.scope) } : caller;
}

const grantArb: fc.Arbitrary<EnvGrant> = fc.record({
  actor: fc.constantFrom(...actors),
  key: fc.constantFrom(...keys),
  permissions: fc.array(fc.constantFrom(...permissions), { maxLength: 5 }),
});

const foreignGrantArb: fc.Arbitrary<EnvGrant> = grantArb.map((grant) =>
  runInNewContext("({ actor: { id: actor.id, kind: actor.kind }, key, permissions: [...permissions] })", grant) as EnvGrant);

const validArb = fc.oneof({ weight: 4, arbitrary: grantArb }, { weight: 1, arbitrary: foreignGrantArb });

const malformedArb: fc.Arbitrary<unknown> = fc.oneof(
  hostileJson,
  crossRealmValue,
  grantArb.chain((grant) => fc.constantFrom<unknown>(
    { ...grant, permissions: grant.permissions.join(",") || "use" },
    { ...grant, permissions: [...grant.permissions, "admin"] },
    { ...grant, permissions: [...grant.permissions, undefined] },
    { ...grant, permissions: undefined },
    { ...grant, actor: { ...grant.actor, kind: "Agent" } },
    { ...grant, actor: { ...grant.actor, id: 1 } },
    { ...grant, actor: null },
    { ...grant, key: [grant.key] },
    { key: grant.key, permissions: grant.permissions },
  )),
);

function isGrant(value: unknown): value is EnvGrant {
  if (typeof value !== "object" || value === null) return false;
  const { actor, key, permissions: list } = value as Record<string, unknown>;
  return typeof key === "string"
    && typeof actor === "object" && actor !== null
    && typeof (actor as Record<string, unknown>).id === "string"
    && ["user", "agent", "service"].includes((actor as Record<string, unknown>).kind as string)
    && Array.isArray(list) && list.every((permission) => (permissions as readonly unknown[]).includes(permission));
}

function inScope(caller: Caller, key: string, permission: EnvPermission): boolean {
  return !caller.scope || caller.scope.some((entry) => entry.key === key && entry.permissions.includes(permission));
}

function expected(grants: readonly unknown[], caller: Caller, key: string, permission: EnvPermission): Outcome {
  if (!inScope(caller, key, permission)) return "ENV_BRIDGE_DENIED";
  if (!grants.every(isGrant)) return "ENV_BRIDGE_OPERATION_FAILED";
  const granted = grants.some((grant) =>
    grant.key === key && grant.actor.id === caller.actor.id && grant.actor.kind === caller.actor.kind && grant.permissions.includes(permission));
  return granted ? "allowed" : "ENV_BRIDGE_DENIED";
}

function bridgeOf(grants: readonly unknown[]) {
  return createEnvBridge({
    runtimeActor: actors[4]!,
    secrets: {
      inspect: async () => ({ revision: "1", updatedAt: "2026-01-01T00:00:00.000Z", preview: "ab••" }),
      read: async () => ({ value: "secret", revision: "1" }),
      replace: async () => ({ revision: "2", updatedAt: "2026-01-01T00:00:00.000Z", activation: "next-resolution" }),
    },
    access: {
      append: async () => {},
      activity: async () => [],
      grants: async () => grants as EnvGrant[],
      setGrant: async () => {},
      revokeGrant: async () => {},
    },
  });
}

const operations: Record<Exclude<EnvPermission, "replace">, (bridge: ReturnType<typeof bridgeOf>, context: EnvAccessContext, key: string) => Promise<unknown>> = {
  inspect: (bridge, context, key) => bridge.inspect(context, key),
  preview: (bridge, context, key) => bridge.preview(context, key),
  use: (bridge, context, key) => bridge.use(context, key, "call", (secret) => secret.unseal()),
};

async function outcome(grants: readonly unknown[], caller: Caller, key: string, permission: Exclude<EnvPermission, "replace">): Promise<Outcome> {
  try {
    await operations[permission](bridgeOf(grants), caller.context, key);
    return "allowed";
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENV_BRIDGE_DENIED" || code === "ENV_BRIDGE_OPERATION_FAILED") return code;
    throw error;
  }
}

async function granted(grants: readonly unknown[], caller: Caller, key: string): Promise<readonly EnvPermission[] | "ENV_BRIDGE_OPERATION_FAILED"> {
  try {
    return await bridgeOf(grants).permissions(caller.context, key);
  } catch (error) {
    expect(error).toMatchObject({ code: "ENV_BRIDGE_OPERATION_FAILED" });
    return "ENV_BRIDGE_OPERATION_FAILED";
  }
}

const checkedArb = fc.constantFrom<Exclude<EnvPermission, "replace">>("inspect", "preview", "use");
const keyArb = fc.constantFrom(...keys);
const grantsArb = fc.array(fc.oneof({ weight: 5, arbitrary: validArb }, { weight: 1, arbitrary: malformedArb }), { maxLength: 6 });

function insertAt<T>(list: readonly T[], item: T, index: number): T[] {
  const at = index % (list.length + 1);
  return [...list.slice(0, at), item, ...list.slice(at)];
}

describe("Env Bridge grants", () => {
  it("allow exactly what the docs say: a grant for the actor kind, actor ID, key, and permission, within the scope", async () => {
    await fc.assert(fc.asyncProperty(grantsArb, callerArb, keyArb, checkedArb, async (grants, unresolved, key, permission) => {
      const caller = await resolve(unresolved);
      expect(await outcome(grants, caller, key, permission)).toBe(expected(grants, caller, key, permission));
      const listed = await granted(grants, caller, key);
      const model = permissions.map((each) => expected(grants, caller, key, each));
      expect(listed).toEqual(model.includes("ENV_BRIDGE_OPERATION_FAILED") ? "ENV_BRIDGE_OPERATION_FAILED" : permissions.filter((_, index) => model[index] === "allowed"));
    }), propertyRuns());
  });

  it("never remove access when a valid grant is added", async () => {
    await fc.assert(fc.asyncProperty(fc.array(validArb, { maxLength: 5 }), validArb, fc.nat(), callerArb, keyArb, checkedArb, async (grants, added, index, unresolved, key, permission) => {
      const caller = await resolve(unresolved);
      const before = await outcome(grants, caller, key, permission);
      if (before === "allowed") expect(await outcome(insertAt(grants, added, index), caller, key, permission)).toBe("allowed");
    }), propertyRuns());
  });

  it("never give access through a malformed grant, wherever it is in the list", async () => {
    await fc.assert(fc.asyncProperty(fc.array(validArb, { maxLength: 5 }), malformedArb, fc.nat(), callerArb, keyArb, checkedArb, async (grants, bad, index, unresolved, key, permission) => {
      const caller = await resolve(unresolved);
      expect(await outcome(insertAt(grants, bad, index), caller, key, permission)).not.toBe("allowed");
    }), propertyRuns());
  });

  it("give the same answer for any order of grants", async () => {
    await fc.assert(fc.asyncProperty(
      grantsArb.chain((grants) => fc.tuple(fc.constant(grants), fc.shuffledSubarray(grants, { minLength: grants.length }))),
      callerArb, keyArb, checkedArb,
      async ([grants, shuffled], unresolved, key, permission) => {
        const caller = await resolve(unresolved);
        expect(await outcome(shuffled, caller, key, permission)).toBe(await outcome(grants, caller, key, permission));
      },
    ), propertyRuns());
  });
});
