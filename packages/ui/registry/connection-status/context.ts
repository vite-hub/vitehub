import type { InjectionKey, Ref } from "vue";
import type { ConnectionStatusState } from "./types.ts";

export const connectionStateKey: InjectionKey<Readonly<Ref<ConnectionStatusState>>> = Symbol("ConnectionStatus");
