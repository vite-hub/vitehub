export type SyncStatusValue = "loading" | "synchronizing" | "synchronized" | "error";

export interface SyncStatusProps {
  status: SyncStatusValue;
}

export interface SyncStatusSlots {
  default?: (props: { status: SyncStatusValue }) => unknown;
}

export interface SyncStatusLabelSlots {
  default?: (props: { status: SyncStatusValue }) => unknown;
}
