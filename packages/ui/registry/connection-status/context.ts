import type { InjectionKey, Ref } from "vue";
import type { ConnectionStatusState } from "./types.ts";

// SAFETY: the symbol is private to this item and always provides this ref type.
export const connectionStateKey: InjectionKey<Readonly<Ref<ConnectionStatusState>>> = Symbol("ConnectionStatus");
