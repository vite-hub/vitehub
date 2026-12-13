import type { InjectionKey, Ref } from "vue";
import type { SyncStatusValue } from "./types.ts";

export const syncStatusKey: InjectionKey<Readonly<Ref<SyncStatusValue>>> = Symbol("SyncStatus");
