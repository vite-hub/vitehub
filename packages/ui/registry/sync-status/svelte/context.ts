import { getContext, setContext } from "svelte";
import type { SyncStatusValue } from "../types.ts";

const key = Symbol("SyncStatus");

export function setSyncStatus(status: () => SyncStatusValue): void {
  setContext(key, status);
}

export function getSyncStatus(): () => SyncStatusValue {
  return getContext<(() => SyncStatusValue) | undefined>(key) ?? (() => "loading");
}
