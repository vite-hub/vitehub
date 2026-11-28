export interface DropFieldProps {
  /** The file types the picker offers, as the `accept` attribute of a file input. */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  label?: string;
  description?: string;
}

export interface DropFieldEmits {
  /** Files were dropped or picked. Without `multiple`, `files` has one file. */
  select: [event: { files: File[] }];
}

export interface DropFieldSlots {
  /** The text of the field. `over` is true while a file is over it. */
  default?: (props: { over: boolean }) => unknown;
}
