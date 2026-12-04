import { vitehubTheme } from "@vite-hub/ui/theme";

export const consoleAppConfig = {
  ...vitehubTheme,
  dashboardPanel: {
    slots: {
      body: "min-h-0 gap-0 p-0 sm:gap-0 sm:p-0",
    },
  },
  dashboardNavbar: {
    slots: {
      root: "h-(--ui-header-height) px-3 sm:px-4",
      title: "text-sm font-medium",
      icon: "size-4 opacity-80",
      left: "gap-1.5",
      right: "gap-1.5",
    },
  },
  editorDragHandle: {
    slots: {
      root: "transition-none",
      handle: "px-0.5 text-dimmed hover:text-highlighted",
    },
  },
  editorSuggestionMenu: {
    defaultVariants: {
      size: "md",
    },
    slots: {
      content: "w-72 max-w-72 rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
      viewport: "divide-y-0",
      group: "p-1.5",
      label: "px-2 pt-1.5 pb-1 text-xs font-medium text-muted",
      item: "h-8 items-center rounded-md px-2 text-[13px]",
      itemWrapper: "flex-row items-center justify-between gap-3",
      itemLabel: "truncate",
      itemDescription: "shrink-0 font-mono text-xs text-dimmed",
    },
  },
  editorToolbar: {
    variants: {
      layout: {
        bubble: {
          base: "rounded-lg border-0 bg-(--vh-floating) p-1 shadow-(--vh-shadow-floating) backdrop-blur-md",
        },
      },
    },
  },
};
