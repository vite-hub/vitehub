// The values follow Liveblocks' Yjs sync status (`loading`, `synchronizing`, `synchronized`), plus `error` for a save
// the server rejected. The parts split as Kibo UI's Status. Pair it with ConnectionStatus: a disconnected editor can
// still have changes waiting to go out.

/** Where local changes stand: not loaded yet, on their way, stored, or rejected. */
export type SyncStatusValue = "loading" | "synchronizing" | "synchronized" | "error";

export interface SyncStatusProps {
  status: SyncStatusValue;
}

export interface SyncStatusSlots {
  /** Replaces the default composition: put `SyncStatusIndicator` and `SyncStatusLabel` in it. */
  default?: (props: { status: SyncStatusValue }) => unknown;
}

export interface SyncStatusLabelSlots {
  /** The text in place of the built-in label of the status. */
  default?: (props: { status: SyncStatusValue }) => unknown;
}
