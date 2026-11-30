export interface DropFieldProps {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  label?: string;
  description?: string;
}

export interface DropFieldEmits {
  select: [event: { files: File[] }];
}

export interface DropFieldSlots {
  default?: (props: { over: boolean }) => unknown;
}
