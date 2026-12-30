import { envAccessAuthority, envIdentifier, grantEnvAccess } from "./access.ts";
import { envBridgeError, sanitizeEnvBridgeError } from "../bridge-error.ts";
import {
  isLazySqlQuery,
  lookupBatchedAuditRead,
  lookupSecretJoinRead,
  registerBatchedAuditRead,
} from "./bridge-fast-path.ts";
import type { EnvAccessContext, EnvAccessStore, EnvActor, EnvBridge, EnvSecretStore } from "../bridge.ts";

export { envBridgeError, isLazySqlQuery, lookupSecretJoinRead, sanitizeEnvBridgeError };
export type { SecretJoinReadHelper } from "./bridge-fast-path.ts";

/** Register a wrapped access.append closure to reuse the batched started-audit + secret read path. */
export function aliasBatchedAuditRead(
  sourceRead: EnvSecretStore["read"],
  sourceAppend: EnvAccessStore["append"],
  targetRead: EnvSecretStore["read"],
  targetAppend: EnvAccessStore["append"],
): void {
  const batched = lookupBatchedAuditRead(sourceRead, sourceAppend);
  if (batched) registerBatchedAuditRead(targetRead, targetAppend, batched);
}

/** Validate an Env bridge operation identifier. */
export function validateEnvOperation(operation: string): void {
  envIdentifier(operation);
}

/**
 * Internal to `@vite-hub/connections`. Call it only after the Connection access policy allows the call.
 * The context works on one bridge, for one Connection token key and one permission.
 */
export function connectionEnvAccess(
  bridge: EnvBridge,
  input: {
    actor: EnvActor;
    name: string;
    permission: "activity" | "replace" | "use";
    traceId?: string;
    invocationId?: string;
  },
): EnvAccessContext {
  return grantEnvAccess(input, {
    kind: "key",
    bridge,
    key: `connection/${input.name}`,
    permissions: [input.permission],
  });
}

/** Return the actor of a context that Env created. Other values fail with `ENV_BRIDGE_UNTRUSTED`. */
export function envAccessActor(context: EnvAccessContext): EnvActor {
  const authority = envAccessAuthority(context);
  if (authority.kind !== "agent") throw envBridgeError("untrusted");
  return { id: context.actor.id, kind: context.actor.kind };
}

/** The registered Agents that the Agent of a context extends, nearest first. Other contexts fail with `ENV_BRIDGE_UNTRUSTED`. */
export function envAccessAgentParents(context: EnvAccessContext): string[] {
  const authority = envAccessAuthority(context);
  if (authority.kind !== "agent") throw envBridgeError("untrusted");
  return [...(authority.parents ?? [])];
}
