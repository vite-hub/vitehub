import type { ConnectionStatusState, ConnectionStatusValue } from "./types.ts";

export function createConnectionState(status: ConnectionStatusValue, onState: (state: ConnectionStatusState) => void) {
  let previous = status;
  let joined = status === "connected";
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = (): ConnectionStatusState => (!joined ? "connecting" : lost ? "reconnecting" : "connected");
  return {
    state,
    set(next: ConnectionStatusValue, delay: number): void {
      if (next === previous) return;
      if (next === "connected") {
        clearTimeout(timer);
        joined = true;
        lost = false;
        onState(state());
      }
      else if (previous === "connected") {
        timer = setTimeout(() => {
          lost = true;
          onState(state());
        }, delay);
      }
      previous = next;
    },
    stop: () => clearTimeout(timer),
  };
}
