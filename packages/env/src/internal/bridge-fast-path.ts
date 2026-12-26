/*
 * Internal fast-path registrations between DatabaseEnvStore, EnvBridge, and the Env HTTP handler.
 * Entries are keyed by the original method closures so custom wrappers, mocks, and spies fall back
 * to the standard unbatched public methods without adding properties to public objects.
 */
import type {
  EnvAccessContext,
  EnvAccessStore,
  EnvActivity,
  EnvBridge,
  EnvPermission,
  EnvSecretMetadata,
  EnvSecretStore,
} from "../bridge.ts";

export type BatchedAuditRead = (
  event: EnvActivity,
  key: string,
) => Promise<(() => Promise<{ value: string; revision?: string } | undefined>) | undefined>;

export type InspectWithPermissions = (
  context: EnvAccessContext,
  key: string,
) => Promise<{ metadata: EnvSecretMetadata | undefined; permissions: readonly EnvPermission[] }>;

const auditReads = new WeakMap<
  EnvSecretStore["read"],
  { append: EnvAccessStore["append"]; run: BatchedAuditRead }
>();
const inspectFastPaths = new WeakMap<
  EnvBridge,
  {
    inspect: EnvBridge["inspect"];
    permissions: EnvBridge["permissions"];
    run: InspectWithPermissions;
  }
>();

export function registerBatchedAuditRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
  run: BatchedAuditRead,
): void {
  auditReads.set(read, { append, run });
}

export function lookupBatchedAuditRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
): BatchedAuditRead | undefined {
  const entry = auditReads.get(read);
  return entry && entry.append === append ? entry.run : undefined;
}

export function registerInspectWithPermissions(
  bridge: EnvBridge,
  inspect: EnvBridge["inspect"],
  permissions: EnvBridge["permissions"],
  run: InspectWithPermissions,
): void {
  inspectFastPaths.set(bridge, { inspect, permissions, run });
}

export function lookupInspectWithPermissions(bridge: EnvBridge): InspectWithPermissions | undefined {
  const entry = inspectFastPaths.get(bridge);
  return entry && bridge.inspect === entry.inspect && bridge.permissions === entry.permissions ? entry.run : undefined;
}
