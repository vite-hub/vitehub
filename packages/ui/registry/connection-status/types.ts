// The parts split as Kibo UI's Status (`Status`, `StatusIndicator`, `StatusLabel`). `status` takes the values that
// y-websocket, Hocuspocus, and y-partyserver emit, so a provider's status passes straight through.

/** A realtime provider's connection status. */
export type ConnectionStatusValue = "connecting" | "connected" | "disconnected";
/** What the parts show: the first connection, a live connection, or a lost one that is coming back. */
export type ConnectionStatusState = "connecting" | "connected" | "reconnecting";

export interface ConnectionStatusProps {
  status: ConnectionStatusValue;
  /** How long, in ms, a lost connection stays "connected" before it shows "reconnecting". Most drops are back sooner. */
  delay?: number;
}

export interface ConnectionStatusSlots {
  /** Replaces the default composition: put `ConnectionStatusIndicator` and `ConnectionStatusLabel` in it. */
  default?: (props: { state: ConnectionStatusState }) => unknown;
}

export interface ConnectionStatusLabelSlots {
  /** The text in place of the built-in label of the state. */
  default?: (props: { state: ConnectionStatusState }) => unknown;
}
