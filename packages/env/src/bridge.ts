import { envBridgeError, sanitizeEnvBridgeError } from "./bridge-error.ts";
import {
  envAccessAuthority,
  envIdentifier as identifier,
  grantEnvAccess,
  validateEnvActor as validateActor,
  type EnvAuthority,
  type EnvAttribution,
  type envAccessGrant,
} from "./internal/access.ts";
import {
  lookupBatchedAuditRead,
  lookupBatchedMultiRead,
  registerInspectWithPermissions,
  type BatchedMultiRead,
  type BatchedSecretOutcome,
} from "./internal/bridge-fast-path.ts";
import { SecretEnv } from "./secret.ts";
import type { EnvProvider, EnvProviderValues } from "./types.ts";

const allPermissions = ["inspect", "preview", "replace", "use"] as const;
const encoder = new TextEncoder();

export type EnvPermission = (typeof allPermissions)[number];
export interface EnvActor {
  id: string;
  kind: "user" | "agent" | "service";
}
/** A ceiling over durable grants, from a verified Agent token. */
export type EnvAccessScope = readonly { readonly key: string; readonly permissions: readonly EnvPermission[] }[];
/**
 * A frozen context that only Env creates. Use the type in application code, but get the value from
 * `createEnvAuthenticator()`, the bridge runtime, or a ViteHub integration. Keep it in trusted request code.
 */
export interface EnvAccessContext {
  readonly [envAccessGrant]: true;
  readonly actor: Readonly<EnvActor>;
  /** Only `createEnvAuthenticator()` creates an administrator context. */
  readonly admin?: true;
  /** Optional credential/permission ceiling from a verified agent token. */
  readonly scope?: EnvAccessScope;
  readonly traceId?: string;
  readonly invocationId?: string;
}
export interface EnvGrant {
  actor: EnvActor;
  key: string;
  permissions: readonly EnvPermission[];
}
export interface EnvSecretMetadata {
  revision: string;
  updatedAt: string;
  preview?: string;
}
export interface EnvReplacement extends EnvSecretMetadata {
  activation: "next-resolution" | "restart" | "deploy";
}
export interface EnvSecretStore {
  inspect(key: string): Promise<EnvSecretMetadata | undefined>;
  read(key: string): Promise<{ value: string; revision?: string } | undefined>;
  replace(input: {
    key: string;
    value: string;
    expectedRevision: string | null;
  }): Promise<EnvReplacement>;
}
export interface EnvActivity {
  id: string;
  operationId: string;
  timestamp: string;
  actor: EnvActor;
  key: string;
  /** `remove`: a store deleted the key, such as the env values of a Console. The bridge never writes it. */
  action: "inspect" | "preview" | "replace" | "remove" | "resolve" | "use" | "grant" | "revoke";
  outcome: "started" | "succeeded" | "failed" | "denied";
  revision?: string;
  operation?: string;
  target?: EnvActor;
  permissions?: readonly EnvPermission[];
  traceId?: string;
  invocationId?: string;
}
export interface EnvAccessStore {
  append(event: EnvActivity): Promise<void>;
  activity(input: { key: string; before?: string; limit: number }): Promise<readonly EnvActivity[]>;
  grants(key: string): Promise<readonly EnvGrant[]>;
  setGrant(grant: EnvGrant): Promise<void>;
  revokeGrant(actor: EnvActor, key: string): Promise<void>;
}
export interface EnvBridgeOptions {
  secrets: EnvSecretStore;
  access: EnvAccessStore;
  /** The identity of this runtime. Reads without an explicit access context get only its durable grants. */
  runtimeActor: EnvActor;
  /** Optional trace and invocation IDs for runtime reads, from trusted invocation context. */
  runtimeAttribution?: () => EnvAttribution | undefined | Promise<EnvAttribution | undefined>;
  /** Export already persisted events, for example through evlog. */
  emit?: (event: EnvActivity) => void | Promise<void>;
}
export interface EnvBridge extends EnvProvider {
  permissions(context: EnvAccessContext, key: string): Promise<readonly EnvPermission[]>;
  inspect(context: EnvAccessContext, key: string): Promise<EnvSecretMetadata | undefined>;
  preview(context: EnvAccessContext, key: string): Promise<Pick<EnvSecretMetadata, "preview"> | undefined>;
  replace(
    context: EnvAccessContext,
    input: { key: string; value: string; expectedRevision: string | null },
  ): Promise<EnvReplacement>;
  /** Run with the read secret and its revision, when the store provides one. */
  use<T>(
    context: EnvAccessContext,
    key: string,
    operation: string,
    run: (secret: SecretEnv<string>, metadata?: Readonly<{ revision?: string }>) => T | Promise<T>,
  ): Promise<T>;
  activity(
    context: EnvAccessContext,
    key: string,
    before?: string,
  ): Promise<readonly EnvActivity[]>;
  grants(context: EnvAccessContext, key: string): Promise<readonly EnvGrant[]>;
  grant(context: EnvAccessContext, grant: EnvGrant): Promise<void>;
  revoke(context: EnvAccessContext, actor: EnvActor, key: string): Promise<void>;
}

async function safe<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw sanitizeEnvBridgeError(error);
  }
}

export function createEnvBridge(options: EnvBridgeOptions): EnvBridge {
  async function emitEvent(event: EnvActivity): Promise<void> {
    try {
      await options.emit?.(structuredClone(event));
    } catch {
      console.warn(`[vitehub] Env activity export failed for event ${event.id}. The activity store keeps the event.`);
    }
  }
  async function persist(event: EnvActivity): Promise<void> {
    try {
      await options.access.append(event);
    } catch {
      throw envBridgeError("audit_failed");
    }
    await emitEvent(event);
  }
  function validateGrantList(grants: readonly EnvGrant[]): void {
    if (!Array.isArray(grants)) throw envBridgeError("operation_failed");
    for (const grant of grants) {
      if (
        !grant ||
        typeof grant !== "object" ||
        typeof grant.key !== "string" ||
        !grant.actor ||
        typeof grant.actor !== "object" ||
        typeof grant.actor.id !== "string" ||
        !["user", "agent", "service"].includes(grant.actor.kind) ||
        !Array.isArray(grant.permissions) ||
        !grant.permissions.every(
          (value: unknown) => typeof value === "string" && ["inspect", "preview", "replace", "use"].includes(value),
        )
      )
        throw envBridgeError("operation_failed");
    }
  }
  async function loadValidatedGrants(key: string): Promise<readonly EnvGrant[]> {
    return await safe(async () => {
      const grants = await options.access.grants(key);
      validateGrantList(grants);
      return grants;
    });
  }
  function resolvePermissionsFromGrants(
    authority: EnvAuthority,
    context: EnvAccessContext,
    key: string,
    grants: readonly EnvGrant[] | undefined,
  ): EnvPermission[] {
    if (authority.kind === "admin") return [...allPermissions];
    if (authority.bridge && authority.bridge !== bridge) return [];
    if (authority.kind === "key") {
      return authority.key === key
        ? allPermissions.filter((permission) => authority.permissions.includes(permission))
        : [];
    }
    const candidates = authority.scope
      ? allPermissions.filter((permission) =>
          authority.scope!.some((grant) => grant.key === key && grant.permissions.includes(permission)),
        )
      : allPermissions;
    if (!candidates.length || !grants) return [];
    return candidates.filter((permission) =>
      grants.some(
        (grant) =>
          grant.key === key &&
          grant.actor.id === context.actor.id &&
          grant.actor.kind === context.actor.kind &&
          grant.permissions.includes(permission),
      ),
    );
  }
  async function resolvePermissions(
    context: EnvAccessContext,
    key: string,
  ): Promise<readonly EnvPermission[]> {
    const authority = envAccessAuthority(context);
    identifier(key);
    validateActor(context.actor);
    if (authority.kind === "admin") return [...allPermissions];
    if (authority.bridge && authority.bridge !== bridge) return [];
    if (authority.kind === "key") {
      return authority.key === key
        ? allPermissions.filter((permission) => authority.permissions.includes(permission))
        : [];
    }
    const candidates = authority.scope
      ? allPermissions.filter((permission) =>
          authority.scope!.some((grant) => grant.key === key && grant.permissions.includes(permission)),
        )
      : allPermissions;
    if (!candidates.length) return [];
    const grants = await loadValidatedGrants(key);
    return resolvePermissionsFromGrants(authority, context, key, grants);
  }
  async function allowed(
    context: EnvAccessContext,
    key: string,
    permission: EnvPermission | "activity" | "admin",
  ): Promise<boolean> {
    const authority = envAccessAuthority(context);
    identifier(key);
    validateActor(context.actor);
    if (authority.kind === "admin") return true;
    if (authority.bridge && authority.bridge !== bridge) return false;
    if (authority.kind === "key")
      return authority.key === key && permission !== "admin" && authority.permissions.includes(permission);
    if (permission === "admin" || permission === "activity") return false;
    if (
      authority.scope &&
      !authority.scope.some((grant) => grant.key === key && grant.permissions.includes(permission))
    )
      return false;
    const grants = await loadValidatedGrants(key);
    return grants.some(
      (grant) =>
        grant.key === key &&
        grant.actor.id === context.actor.id &&
        grant.actor.kind === context.actor.kind &&
        grant.permissions.includes(permission),
    );
  }
  function createEventFactory(
    context: EnvAccessContext,
    key: string,
    action: EnvActivity["action"],
    operation?: string,
    metadata?: {
      target?: EnvActor;
      permissions?: readonly EnvPermission[];
    },
  ): (outcome: EnvActivity["outcome"]) => EnvActivity {
    const operationId = crypto.randomUUID();
    const base = {
      operationId,
      actor: { id: context.actor.id, kind: context.actor.kind },
      key,
      action,
      ...(context.traceId ? { traceId: context.traceId } : {}),
      ...(context.invocationId ? { invocationId: context.invocationId } : {}),
      ...(operation ? { operation } : {}),
      ...(metadata?.target ? { target: metadata.target } : {}),
      ...(metadata?.permissions ? { permissions: metadata.permissions } : {}),
    };
    return (outcome) => ({
      ...base,
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      outcome,
    });
  }
  async function audited<T>(
    context: EnvAccessContext,
    key: string,
    action: EnvActivity["action"],
    permission: EnvPermission | "activity" | "admin",
    run: () => Promise<T>,
    operation?: string,
    metadata?: {
      revision?: () => string | undefined;
      target?: EnvActor;
      permissions?: readonly EnvPermission[];
    },
  ): Promise<T> {
    envAccessAuthority(context);
    identifier(key);
    validateActor(context.actor);
    const event = createEventFactory(context, key, action, operation, metadata);
    if (!(await allowed(context, key, permission))) {
      await persist(event("denied"));
      throw envBridgeError("denied");
    }
    await persist(event("started"));
    let value: T;
    try {
      value = await run();
    } catch (error) {
      const revision = metadata?.revision?.();
      await persist({ ...event("failed"), ...(revision ? { revision } : {}) });
      throw sanitizeEnvBridgeError(error);
    }
    const revision = metadata?.revision?.();
    await persist({ ...event("succeeded"), ...(revision ? { revision } : {}) });
    return value;
  }
  async function auditedSecretRead<T>(
    context: EnvAccessContext,
    key: string,
    action: "resolve" | "use",
    run: (secret: { value: string; revision?: string } | undefined) => Promise<T>,
    operation?: string,
  ): Promise<T> {
    envAccessAuthority(context);
    identifier(key);
    validateActor(context.actor);
    const event = createEventFactory(context, key, action, operation);
    if (!(await allowed(context, key, "use"))) {
      await persist(event("denied"));
      throw envBridgeError("denied");
    }
    const batchedRead = lookupBatchedAuditRead(options.secrets.read, options.access.append);
    let resolveSecret: (() => Promise<{ value: string; revision?: string } | undefined>) | undefined;
    if (batchedRead) {
      const started = event("started");
      try {
        resolveSecret = await batchedRead(started, key);
      } catch {
        throw envBridgeError("audit_failed");
      }
      if (resolveSecret) await emitEvent(started);
    }
    if (!resolveSecret) {
      await persist(event("started"));
      resolveSecret = () => options.secrets.read(key);
    }
    let revision: string | undefined;
    let value: T;
    try {
      const secret = await resolveSecret();
      revision = secret?.revision;
      value = await run(secret);
    } catch (error) {
      await persist({ ...event("failed"), ...(revision ? { revision } : {}) });
      throw sanitizeEnvBridgeError(error);
    }
    await persist({ ...event("succeeded"), ...(revision ? { revision } : {}) });
    return value;
  }
  async function readSequential(
    context: EnvAccessContext,
    keys: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<EnvProviderValues> {
    const values: Array<[string, string | undefined]> = [];
    for (const key of keys) {
      signal?.throwIfAborted();
      const secret = await auditedSecretRead(context, key, "resolve", async (loaded) => loaded);
      signal?.throwIfAborted();
      values.push([key, secret?.value]);
    }
    return Object.fromEntries(values);
  }
  async function readBatched(
    context: EnvAccessContext,
    keys: readonly string[],
    signal: AbortSignal | undefined,
    multiRead: BatchedMultiRead,
  ): Promise<EnvProviderValues> {
    signal?.throwIfAborted();
    const authority = envAccessAuthority(context);
    validateActor(context.actor);

    const needsGrants =
      (authority.kind === "actor" || authority.kind === "agent") &&
      !(authority.bridge && authority.bridge !== bridge);

    if (needsGrants && !multiRead.grants) {
      return await readSequential(context, keys, signal);
    }

    type Stop =
      | { readonly kind: "denied"; readonly key: string }
      | { readonly kind: "invalid" }
      | { readonly kind: "error"; readonly error: unknown };

    const candidateKeys: string[] = [];
    let stop: Stop | undefined;

    for (const key of keys) {
      try {
        identifier(key);
      } catch {
        stop = { kind: "invalid" };
        break;
      }
      if (authority.kind === "admin") {
        candidateKeys.push(key);
        continue;
      }
      if (authority.bridge && authority.bridge !== bridge) {
        stop = { kind: "denied", key };
        break;
      }
      if (authority.kind === "key") {
        if (authority.key === key && authority.permissions.includes("use")) {
          candidateKeys.push(key);
        } else {
          stop = { kind: "denied", key };
          break;
        }
        continue;
      }
      if (
        authority.scope &&
        !authority.scope.some((grant) => grant.key === key && grant.permissions.includes("use"))
      ) {
        stop = { kind: "denied", key };
        break;
      }
      candidateKeys.push(key);
    }

    let allowedKeys: string[] = candidateKeys;
    if (needsGrants && candidateKeys.length > 0) {
      const distinctCandidates = [...new Set(candidateKeys)];
      const grantLoaders = await safe(() => multiRead.grants!(distinctCandidates));
      signal?.throwIfAborted();
      const validatedByKey = new Map<string, readonly EnvGrant[]>();
      allowedKeys = [];
      for (const key of candidateKeys) {
        let grants = validatedByKey.get(key);
        if (!grants) {
          try {
            grants = await safe(async () => {
              const loaded = grantLoaders.get(key)?.() ?? [];
              validateGrantList(loaded);
              return loaded;
            });
          } catch (error) {
            stop = { kind: "error", error };
            break;
          }
          validatedByKey.set(key, grants);
        }
        const permitted = grants.some(
          (grant) =>
            grant.key === key &&
            grant.actor.id === context.actor.id &&
            grant.actor.kind === context.actor.kind &&
            grant.permissions.includes("use"),
        );
        if (!permitted) {
          stop = { kind: "denied", key };
          break;
        }
        allowedKeys.push(key);
      }
    }

    signal?.throwIfAborted();

    if (allowedKeys.length === 0) {
      if (stop?.kind === "denied") {
        await persist(createEventFactory(context, stop.key, "resolve")("denied"));
        throw envBridgeError("denied");
      }
      if (stop?.kind === "invalid") throw envBridgeError("invalid");
      if (stop?.kind === "error") throw sanitizeEnvBridgeError(stop.error);
      return {};
    }

    const factories = allowedKeys.map((key) => createEventFactory(context, key, "resolve"));
    const startedEvents = factories.map((factory) => factory("started"));
    const distinctAllowed = [...new Set(allowedKeys)];
    let resolveSecrets: () => Promise<ReadonlyMap<string, BatchedSecretOutcome>>;
    try {
      resolveSecrets = await multiRead.readMany(startedEvents, distinctAllowed);
    } catch {
      throw envBridgeError("audit_failed");
    }
    for (const event of startedEvents) await emitEvent(event);

    let resultsByKey: ReadonlyMap<string, BatchedSecretOutcome>;
    try {
      resultsByKey = await resolveSecrets();
    } catch (error) {
      const failedEvents = factories.map((factory) => factory("failed"));
      try {
        await multiRead.appendMany(failedEvents);
      } catch {
        throw envBridgeError("audit_failed");
      }
      for (const event of failedEvents) await emitEvent(event);
      throw sanitizeEnvBridgeError(error);
    }

    const terminalEvents: EnvActivity[] = [];
    const values: Array<[string, string | undefined]> = [];
    let firstFailure: { error: unknown } | undefined;

    for (let index = 0; index < allowedKeys.length; index++) {
      const key = allowedKeys[index]!;
      const outcome = resultsByKey.get(key);
      if (outcome && outcome.ok) {
        const revision = outcome.secret?.revision;
        terminalEvents.push({
          ...factories[index]!("succeeded"),
          ...(revision ? { revision } : {}),
        });
        values.push([key, outcome.secret?.value]);
      } else {
        terminalEvents.push(factories[index]!("failed"));
        firstFailure ??= { error: outcome ? outcome.error : envBridgeError("operation_failed") };
      }
    }

    if (!firstFailure && !signal?.aborted && stop?.kind === "denied") {
      terminalEvents.push(createEventFactory(context, stop.key, "resolve")("denied"));
    }

    try {
      await multiRead.appendMany(terminalEvents);
    } catch {
      throw envBridgeError("audit_failed");
    }
    for (const event of terminalEvents) await emitEvent(event);

    if (firstFailure) throw sanitizeEnvBridgeError(firstFailure.error);
    signal?.throwIfAborted();
    if (stop?.kind === "denied") throw envBridgeError("denied");
    if (stop?.kind === "invalid") throw envBridgeError("invalid");
    if (stop?.kind === "error") throw sanitizeEnvBridgeError(stop.error);
    return Object.fromEntries(values);
  }
  const bridge: EnvBridge = {
    permissions: (context, key) => resolvePermissions(context, key),
    async read({ keys, signal, access }): Promise<EnvProviderValues> {
      const context =
        access ??
        grantEnvAccess(
          { ...(await options.runtimeAttribution?.()), actor: options.runtimeActor },
          { kind: "actor", bridge },
        );
      if (keys.length > 1) {
        const multiRead = lookupBatchedMultiRead(options.secrets.read, options.access.append, options.access.grants);
        if (multiRead) {
          return await readBatched(context, keys, signal, multiRead);
        }
      }
      return await readSequential(context, keys, signal);
    },
    inspect: (context, key) =>
      audited(context, key, "inspect", "inspect", async () => {
        const value = await options.secrets.inspect(key);
        return value ? { revision: value.revision, updatedAt: value.updatedAt } : undefined;
      }),
    preview: (context, key) =>
      audited(context, key, "preview", "preview", async () => {
        const value = await options.secrets.inspect(key);
        return value?.preview ? { preview: value.preview } : undefined;
      }),
    replace: (context, input) => {
      let revision: string | undefined;
      return audited(
        context,
        input.key,
        "replace",
        "replace",
        async () => {
          if (!input.value || encoder.encode(input.value).length > 32_768)
            throw envBridgeError("invalid");
          const replacement = await options.secrets.replace(input);
          revision = replacement.revision;
          return replacement;
        },
        undefined,
        { revision: () => revision },
      );
    },
    use: (context, key, operation, run) => {
      identifier(operation);
      return auditedSecretRead(
        context,
        key,
        "use",
        async (secret) => {
          if (!secret) throw envBridgeError("missing");
          return await run(new SecretEnv(secret.value), { revision: secret.revision });
        },
        operation,
      );
    },
    async activity(context, key, before) {
      if (!(await allowed(context, key, "activity"))) throw envBridgeError("denied");
      return await safe(() => options.access.activity({ key, before, limit: 100 }));
    },
    async grants(context, key) {
      if (!(await allowed(context, key, "admin"))) throw envBridgeError("denied");
      return await safe(() => options.access.grants(key));
    },
    async grant(context, grant) {
      validateActor(grant.actor);
      if (!Array.isArray(grant.permissions) || !grant.permissions.length || grant.permissions.some(permission => !["inspect", "preview", "replace", "use"].includes(permission))) throw envBridgeError("invalid");
      return audited(context, grant.key, "grant", "admin", () => options.access.setGrant(grant), undefined, { target: grant.actor, permissions: grant.permissions });
    },
    async revoke(context, actor, key) {
      validateActor(actor);
      return audited(context, key, "revoke", "admin", () => options.access.revokeGrant(actor, key), undefined, { target: actor });
    },
  };
  registerInspectWithPermissions(bridge, bridge.inspect, bridge.permissions, async (context, key) => {
    const authority = envAccessAuthority(context);
    identifier(key);
    validateActor(context.actor);
    const event = createEventFactory(context, key, "inspect");
    if (
      authority.kind !== "admin" &&
      ((authority.bridge && authority.bridge !== bridge) ||
        (authority.kind === "key" && (authority.key !== key || !authority.permissions.includes("inspect"))) ||
        ((authority.kind === "actor" || authority.kind === "agent") &&
          authority.scope &&
          !authority.scope.some((grant) => grant.key === key && grant.permissions.includes("inspect"))))
    ) {
      await persist(event("denied"));
      throw envBridgeError("denied");
    }
    const grants =
      authority.kind === "admin" || authority.kind === "key"
        ? undefined
        : await loadValidatedGrants(key);
    const permissions = resolvePermissionsFromGrants(authority, context, key, grants);
    if (!permissions.includes("inspect")) {
      await persist(event("denied"));
      throw envBridgeError("denied");
    }
    await persist(event("started"));
    let metadata: EnvSecretMetadata | undefined;
    try {
      const value = await options.secrets.inspect(key);
      metadata = value ? { revision: value.revision, updatedAt: value.updatedAt } : undefined;
    } catch (error) {
      await persist(event("failed"));
      throw sanitizeEnvBridgeError(error);
    }
    await persist(event("succeeded"));
    return { metadata, permissions };
  });
  return bridge;
}

export { createEnvAuthenticator } from "./auth.ts";
export type { EnvAgentScope, EnvAgentSession, EnvAuthenticatorOptions, EnvHumanSession } from "./auth.ts";
export { createEnvBridgeHandler } from "./http.ts";
export type { EnvBridgeRequestOptions, EnvManagement, EnvManagementResolver } from "./http.ts";
