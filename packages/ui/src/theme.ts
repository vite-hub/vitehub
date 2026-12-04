const dialogSlots = {
  content: "divide-y-0",
  header: "min-h-0 shrink-0 px-4 pt-4 pb-2 last:pb-4 sm:px-6 sm:pt-6 sm:pb-3 sm:last:pb-6",
  body: "px-4 py-1 last:pb-4 sm:px-6 sm:py-1 sm:last:pb-6",
  footer: "justify-end gap-2 px-4 pt-3 pb-4 sm:px-6 sm:pt-5 sm:pb-6",
  close: "static ms-auto -me-1 -mt-1 shrink-0 self-start",
};

/**
 * The ViteHub design system as Nuxt UI app config: Lucide icons, black and white actions, Geist radii, underline tabs,
 * and the layered floating surfaces. Pair it with `@vite-hub/ui/theme.css`, which holds the tokens and the one focus
 * rule. An app passes it as `appConfig.ui` and merges its own slots over it with `defu`.
 */
export const vitehubTheme = {
  colors: {
    error: "red",
    info: "sky",
    neutral: "neutral",
    primary: "neutral",
    success: "emerald",
    warning: "amber",
  },
  icons: {
    arrowDown: "i-lucide-arrow-down",
    arrowLeft: "i-lucide-arrow-left",
    arrowRight: "i-lucide-arrow-right",
    arrowUp: "i-lucide-arrow-up",
    caution: "i-lucide-triangle-alert",
    check: "i-lucide-check",
    chevronDoubleLeft: "i-lucide-chevrons-left",
    chevronDoubleRight: "i-lucide-chevrons-right",
    chevronDown: "i-lucide-chevron-down",
    chevronLeft: "i-lucide-chevron-left",
    chevronRight: "i-lucide-chevron-right",
    chevronUp: "i-lucide-chevron-up",
    close: "i-lucide-x",
    copy: "i-lucide-copy",
    copyCheck: "i-lucide-check",
    dark: "i-lucide-moon",
    drag: "i-lucide-grip-vertical",
    ellipsis: "i-lucide-ellipsis",
    error: "i-lucide-circle-alert",
    external: "i-lucide-arrow-up-right",
    eye: "i-lucide-eye",
    eyeOff: "i-lucide-eye-off",
    file: "i-lucide-file",
    folder: "i-lucide-folder",
    folderOpen: "i-lucide-folder-open",
    hash: "i-lucide-hash",
    info: "i-lucide-info",
    light: "i-lucide-sun",
    loading: "i-lucide-loader-circle",
    menu: "i-lucide-menu",
    minus: "i-lucide-minus",
    panelClose: "i-lucide-panel-left-close",
    panelOpen: "i-lucide-panel-left-open",
    plus: "i-lucide-plus",
    reload: "i-lucide-refresh-cw",
    search: "i-lucide-search",
    stop: "i-lucide-square",
    star: "i-lucide-star",
    success: "i-lucide-circle-check",
    system: "i-lucide-monitor",
    tip: "i-lucide-lightbulb",
    upload: "i-lucide-upload",
    warning: "i-lucide-triangle-alert",
  },
  alert: {
    defaultVariants: {
      color: "neutral",
      variant: "subtle",
    },
    slots: {
      root: "rounded-lg p-3 gap-2",
      title: "text-[13px] font-medium",
      description: "text-xs leading-5 opacity-100",
      icon: "size-4 mt-0.5",
    },
  },
  badge: {
    defaultVariants: {
      color: "neutral",
      variant: "subtle",
    },
    slots: {
      base: "font-medium",
    },
    variants: {
      size: {
        xs: { base: "px-1.5 py-0 text-xs/4" },
        sm: { base: "px-1.5 py-0.5 text-xs/4" },
      },
    },
  },
  kbd: {
    variants: {
      size: {
        sm: "text-xs",
        md: "text-xs",
      },
    },
  },
  button: {
    defaultVariants: {
      color: "neutral",
      size: "sm",
    },
    slots: {
      base: "rounded-md font-medium disabled:opacity-50 aria-disabled:opacity-50 transition-[color,background-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
      leadingIcon: "size-4 opacity-80",
      trailingIcon: "size-3.5 opacity-75",
    },
    compoundVariants: [{ variant: "ghost", class: "aria-pressed:bg-elevated aria-pressed:text-highlighted" }],
  },
  card: {
    slots: {
      root: "rounded-lg",
      header: "px-4 py-3 sm:px-4",
      body: "p-4 sm:p-4",
      footer: "px-4 py-3 sm:px-4",
    },
  },
  dropdownMenu: {
    slots: {
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
      label: "text-xs font-medium text-muted",
      itemDescription: "text-clip whitespace-normal",
    },
  },
  contextMenu: {
    slots: {
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
      label: "text-xs font-medium text-muted",
      itemDescription: "text-clip whitespace-normal",
    },
  },
  editorSuggestionMenu: {
    slots: {
      content: "data-[state=open]:animate-none data-[state=closed]:animate-none",
    },
  },
  empty: {
    slots: {
      root: "gap-3 p-5",
      title: "text-sm font-medium",
      description: "text-xs leading-5",
      actions: "mt-1",
    },
  },
  input: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: "focus-visible:ring-2" },
      { fixed: false, size: "sm", class: "md:text-sm/4" },
    ],
    slots: {
      base: "pointer-coarse:text-base",
      leadingIcon: "size-4 opacity-80",
      trailingIcon: "size-3.5 opacity-75",
    },
  },
  inputMenu: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: "focus-visible:ring-2" },
      { fixed: false, size: "sm", class: "md:text-sm/4" },
    ],
    slots: {
      base: "pointer-coarse:text-base",
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
    },
  },
  inputNumber: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: "focus-visible:ring-2" },
      { fixed: false, size: "sm", class: "md:text-sm/4" },
    ],
    slots: {
      base: "pointer-coarse:text-base",
    },
  },
  inputTags: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: { root: "has-focus-visible:ring-2" } },
      { fixed: false, size: "sm", class: { root: "md:text-sm/4" } },
    ],
    slots: {
      root: "pointer-coarse:text-base",
    },
  },
  modal: {
    slots: { ...dialogSlots },
    variants: {
      overlay: {
        true: {
          overlay: "bg-black/40 dark:bg-black/60",
        },
      },
      transition: {
        true: {
          overlay: "data-[state=open]:animate-none data-[state=closed]:animate-none",
          content: "data-[state=open]:animate-none data-[state=closed]:animate-none",
        },
      },
      fullscreen: {
        false: {
          content: "max-w-md rounded-xl ring-0 shadow-(--vh-shadow-dialog)",
        },
      },
    },
  },
  pageCard: {
    slots: {
      root: "rounded-lg",
      container: "gap-0 p-4 sm:p-4",
      leading: "mb-3 size-8 justify-center rounded-md bg-elevated/60",
      leadingIcon: "size-4 text-muted opacity-80",
      title: "text-sm font-medium",
      description: "mt-1 text-xs/5 text-muted",
    },
  },
  popover: {
    slots: {
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
    },
  },
  select: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: "focus-visible:ring-2" },
      { fixed: false, size: "sm", class: "md:text-sm/4" },
    ],
    slots: {
      base: "pointer-coarse:text-base",
      leadingIcon: "size-4 opacity-80",
      trailingIcon: "size-3.5 opacity-75",
      itemLeadingIcon: "size-4 opacity-80",
      itemTrailingIcon: "size-3.5 opacity-75",
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md",
    },
    variants: {
      position: {
        popper: { content: "data-[state=open]:animate-none data-[state=closed]:animate-none" },
      },
    },
  },
  selectMenu: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [
      { variant: ["outline", "subtle"], class: "focus-visible:ring-2" },
      { fixed: false, size: "sm", class: "md:text-sm/4" },
    ],
    slots: {
      base: "pointer-coarse:text-base",
      content: "rounded-xl ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=open]:animate-none data-[state=closed]:animate-none",
    },
  },
  slideover: {
    slots: { ...dialogSlots },
    variants: {
      transition: {
        true: {
          overlay: "data-[state=open]:animate-none data-[state=closed]:animate-none",
        },
      },
    },
    compoundVariants: [{ transition: true, class: { content: "data-[state=open]:animate-none data-[state=closed]:animate-none" } }],
  },
  switch: {
    slots: {
      thumb: "transition-none data-[state=unchecked]:scale-75",
    },
  },
  table: {
    slots: {
      th: "h-9 px-2.5 py-2 text-xs font-medium text-muted",
      td: "h-9 px-2.5 py-2 text-[13px] tabular-nums text-toned",
    },
  },
  tabs: {
    defaultVariants: {
      color: "neutral",
      size: "sm",
      variant: "link",
    },
    slots: {
      list: "gap-1",
      trigger: "data-[state=inactive]:text-muted data-[state=active]:text-highlighted hover:data-[state=inactive]:not-disabled:text-highlighted",
      indicator: "bg-(--ui-text-highlighted) transition-none",
    },
    variants: {
      size: {
        sm: { trigger: "h-8 px-2.5 py-0 text-sm gap-1.5", leadingIcon: "size-4" },
        md: { trigger: "h-9 px-3 py-0 text-sm gap-1.5", leadingIcon: "size-4" },
      },
    },
  },
  textarea: {
    defaultVariants: {
      size: "sm",
    },
    compoundVariants: [{ variant: ["outline", "subtle"], class: "focus-visible:ring-2" }],
    slots: {
      base: "pointer-coarse:text-base",
    },
  },
  toast: {
    slots: {
      root: "rounded-xl ring-0 shadow-(--vh-shadow-floating)",
    },
  },
  toaster: {
    slots: {
      base: "animate-none! transition-none",
    },
  },
  tooltip: {
    slots: {
      content: "rounded-md ring-0 bg-(--vh-floating) shadow-(--vh-shadow-floating) backdrop-blur-md data-[state=delayed-open]:animate-none data-[state=instant-open]:animate-none data-[state=closed]:animate-none",
    },
  },
};

export type ViteHubTheme = typeof vitehubTheme;
