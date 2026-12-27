/*
 * Internal fast-path registrations between DatabaseEnvStore, EnvBridge, and the Env HTTP handler.
 * Entries are keyed by the original method closures so custom wrappers, mocks, and spies fall back
 * to the standard unbatched public methods without adding properties to public objects.
 */
import type { SQL } from "drizzle-orm";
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

export interface SecretJoinReadHelper {
  readonly prepareJoinRead: (key: string) => {
    readonly payloadExpr: SQL;
    readonly decode: (
      stored: { readonly revision: unknown; readonly payload: unknown } | undefined,
    ) => Promise<{ value: string; revision: string } | undefined>;
  };
}

export function isLazySqlQuery(statement: unknown): boolean {
  return (
    typeof statement === "object" &&
    statement !== null &&
    "then" in statement &&
    (typeof Reflect.get(statement, "_prepare") === "function" ||
      typeof Reflect.get(statement, "getSQL") === "function")
  );
}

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
  WeakMap<EnvAccessStore["append"], BatchedAuditRead>
>();
const secretJoinReads = new WeakMap<EnvSecretStore["read"], SecretJoinReadHelper>();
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

export function registerSecretJoinRead(
  read: EnvSecretStore["read"],
  helper: SecretJoinReadHelper,
): void {
  secretJoinReads.set(read, helper);
}

export function lookupSecretJoinRead(
  read: EnvSecretStore["read"],
): SecretJoinReadHelper | undefined {
  return secretJoinReads.get(read);
}

export function registerBatchedAuditRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
  run: BatchedAuditRead,
): void {
  let byAppend = auditReads.get(read);
  if (!byAppend) {
    byAppend = new WeakMap();
    auditReads.set(read, byAppend);
  }
  byAppend.set(append, run);
}

export function lookupBatchedAuditRead(
  read: EnvSecretStore["read"],
  append: EnvAccessStore["append"],
): BatchedAuditRead | undefined {
  return auditReads.get(read)?.get(append);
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
