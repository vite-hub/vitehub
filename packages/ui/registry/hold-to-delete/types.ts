import type { HoldToDeleteState } from "@vite-hub/ui/motion";

/** The phase of the button: `idle`, `holding`, `leaving`, `undo` or `committing`. */
export type HoldToDeleteStatus = HoldToDeleteState;

export interface HoldToDeleteProps {
  /** Runs the real delete once the Undo window passes. */
  commit: () => void | Promise<void>;
  /** Asks before the hold starts. A `false` cancels. */
  confirm?: () => boolean | Promise<boolean>;
  /** The element that leaves toward the trash at the end of the hold. */
  item?: () => Element | null | undefined;
  /** The text of the button. An empty string gives an icon button. */
  label?: string;
  undoLabel?: string;
  /** How long Undo stays, in milliseconds. */
  undoFor?: number;
  /** The phase, for `v-model:status`. The button sets it. A value from outside is not applied. */
  status?: HoldToDeleteStatus;
}

export interface HoldToDeleteEmits {
  /** The hold ended. Hide the item. */
  delete: [];
  /** Undo was pressed. Show the item again. */
  undo: [];
  error: [event: { error: unknown }];
  "update:status": [status: HoldToDeleteStatus];
}

export interface HoldToDeleteExposed {
  undo: () => void;
}
