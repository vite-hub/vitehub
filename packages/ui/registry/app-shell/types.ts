export interface AppShellLink {
  title: string;
  href: string;
}

export interface AppShellItem<Icon = unknown> {
  title: string;
  href?: string;
  icon?: Icon;
  badge?: string | number;
  children?: AppShellLink[];
}

export interface AppShellGroup<Icon = unknown> {
  label?: string;
  items: AppShellItem<Icon>[];
}

export interface AppShellProps<Icon = unknown, Link = Icon> {
  title: string;
  heading?: string;
  groups: AppShellGroup<Icon>[];
  current?: string;
  link?: Link;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
}

export interface AppShellEmits {
  "update:collapsed": [collapsed: boolean];
}

export interface AppShellSlots {
  default?: () => unknown;
  logo?: () => unknown;
  header?: () => unknown;
  actions?: () => unknown;
  footer?: () => unknown;
}
