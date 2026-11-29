import type { HoldToDeleteState } from "@vite-hub/ui/motion";

export type HoldToDeleteStatus = HoldToDeleteState;

export interface HoldToDeleteProps {
  commit: () => void | Promise<void>;
  confirm?: () => boolean | Promise<boolean>;
  item?: () => Element | null | undefined;
  label?: string;
  undoLabel?: string;
  undoFor?: number;
  status?: HoldToDeleteStatus;
}

export interface HoldToDeleteEmits {
  delete: [];
  undo: [];
  error: [event: { error: unknown }];
  "update:status": [status: HoldToDeleteStatus];
}

export interface HoldToDeleteSlots {
  icon?: () => unknown;
}

export interface HoldToDeleteExposed {
  undo: () => void;
}
