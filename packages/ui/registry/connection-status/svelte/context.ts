import { getContext, setContext } from "svelte";
import type { ConnectionStatusState } from "../types.ts";

const key = Symbol("ConnectionStatus");

export function setConnectionState(state: () => ConnectionStatusState): void {
  setContext(key, state);
}

export function getConnectionState(): () => ConnectionStatusState {
  return getContext<(() => ConnectionStatusState) | undefined>(key) ?? (() => "connecting");
}
