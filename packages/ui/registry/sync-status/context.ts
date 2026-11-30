import type { InjectionKey, Ref } from "vue";
import type { SyncStatusValue } from "./types.ts";

// SAFETY: the symbol is private to this item and always provides this ref type.
export const syncStatusKey: InjectionKey<Readonly<Ref<SyncStatusValue>>> = Symbol("SyncStatus");
