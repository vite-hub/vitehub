export interface DocumentHeaderProps {
  title?: string;
  expanded?: boolean;
  defaultExpanded?: boolean;
  moreLabel?: string;
  lessLabel?: string;
}

export interface DocumentHeaderEmits {
  "update:expanded": [expanded: boolean];
}

export interface DocumentHeaderSlots {
  eyebrow?: () => unknown;
  title?: () => unknown;
  actions?: () => unknown;
  default?: () => unknown;
  more?: () => unknown;
}

export interface DocumentHeaderRowProps {
  label: string;
  control?: string;
  description?: string;
  error?: string;
  missing?: boolean;
  wide?: boolean;
}

export interface DocumentHeaderRowSlots {
  icon?: () => unknown;
  "label-trailing"?: () => unknown;
  default?: () => unknown;
}
