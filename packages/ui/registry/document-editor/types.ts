export type DocumentEditorMode = "rich" | "source";

export interface DocumentEditorProps {
  modelValue?: string;
  defaultValue?: string;
  title?: string;
  mode?: DocumentEditorMode;
  defaultMode?: DocumentEditorMode;
  sourceToggle?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  modeLabel?: string;
  richLabel?: string;
  sourceLabel?: string;
}

export interface DocumentEditorEmits {
  "update:modelValue": [value: string];
  "update:mode": [mode: DocumentEditorMode];
  "update:expanded": [expanded: boolean];
}

export interface DocumentEditorSlots {
  eyebrow?: () => unknown;
  title?: () => unknown;
  actions?: () => unknown;
  properties?: () => unknown;
  more?: () => unknown;
  toolbar?: (props: { mode: DocumentEditorMode }) => unknown;
  body?: (props: { mode: DocumentEditorMode }) => unknown;
  source?: () => unknown;
  default?: () => unknown;
}
