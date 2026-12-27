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
  EnvGrant,
  EnvPermission,
  EnvSecretMetadata,
  EnvSecretStore,
} from "../bridge.ts";

export type BatchedAuditRead = (
  event: EnvActivity,
  key: string,
) => Promise<(() => Promise<{ value: string; revision?: string } | undefined>) | undefined>;

export type BatchedSecretOutcome =
  | { readonly ok: true; readonly secret: { value: string; revision?: string } | undefined }
  | { readonly ok: false; readonly error: unknown };

export interface BatchedMultiRead {
  readonly grants?: (keys: readonly string[]) => Promise<ReadonlyMap<string, () => readonly EnvGrant[]>>;
  readonly readMany: (
    events: readonly EnvActivity[],
    keys: readonly string[],
  ) => Promise<() => Promise<ReadonlyMap<string, BatchedSecretOutcome>>>;
  readonly appendMany: (events: readonly EnvActivity[]) => Promise<void>;
}

export type InspectWithPermissions = (
  context: EnvAccessContext,
  key: string,
) => Promise<{ metadata: EnvSecretMetadata | undefined; permissions: readonly EnvPermission[] }>;

const auditReads = new WeakMap<
  EnvSecretStore["read"],
  { append: EnvAccessStore["append"]; run: BatchedAuditRead }
>();
const multiReads = new WeakMap<
  EnvSecretStore["read"],
  {
    append: EnvAccessStore["append"];
    grants: EnvAccessStore["grants"];
    run: Required<BatchedMultiRead>;
  }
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

export function registerBatchedMultiRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
  grants: EnvAccessStore["grants"],
  run: Required<BatchedMultiRead>,
): void {
  multiReads.set(read, { append, grants, run });
}

export function lookupBatchedMultiRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
  grants: EnvAccessStore["grants"],
): BatchedMultiRead | undefined {
  const entry = multiReads.get(read);
  if (!entry || entry.append !== append) return undefined;
  return {
    readMany: entry.run.readMany,
    appendMany: entry.run.appendMany,
    ...(entry.grants === grants ? { grants: entry.run.grants } : {}),
  };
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
