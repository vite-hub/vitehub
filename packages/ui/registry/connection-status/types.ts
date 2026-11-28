export type ConnectionStatusValue = "connecting" | "connected" | "disconnected";
export type ConnectionStatusState = "connecting" | "connected" | "reconnecting";

export interface ConnectionStatusProps {
  status: ConnectionStatusValue;
  delay?: number;
}

export interface ConnectionStatusSlots {
  default?: (props: { state: ConnectionStatusState }) => unknown;
}

export interface ConnectionStatusLabelSlots {
  default?: (props: { state: ConnectionStatusState }) => unknown;
}
