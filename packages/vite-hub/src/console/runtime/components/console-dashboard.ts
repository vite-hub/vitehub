import { inject, type InjectionKey, provide, type Ref, ref } from "vue";

/**
 * The state that a Console dashboard group shares with its panels, sidebars, and navbars: where sidebars keep their size,
 * the size unit, whether the sidebar is a drawer on a small screen, and whether it is open or collapsed. A navbar toggle
 * opens every sidebar of the group, and a collapse button collapses them.
 */
export interface ConsoleDashboard {
  storageKey: string;
  unit: "rem" | "%" | "px";
  sidebarOpen: Ref<boolean>;
  sidebarDrawer: Ref<boolean>;
  sidebarCollapsed: Ref<boolean>;
  toggleSidebar: () => void;
  collapseSidebar: (collapsed: boolean) => void;
  /** Adds a sidebar to the group. Returns the function that removes it. */
  register: (sidebar: ConsoleDashboardSidebarHandle) => () => void;
}

export interface ConsoleDashboardSidebarHandle {
  toggle: () => void;
  collapse: (collapsed: boolean) => void;
}

const key: InjectionKey<ConsoleDashboard> = Symbol("ConsoleDashboard");

function createConsoleDashboard(storageKey: string, unit: ConsoleDashboard["unit"]): ConsoleDashboard {
  const sidebars = new Set<ConsoleDashboardSidebarHandle>();
  return {
    storageKey,
    unit,
    sidebarOpen: ref(false),
    sidebarDrawer: ref(false),
    sidebarCollapsed: ref(false),
    toggleSidebar: () => sidebars.forEach(sidebar => sidebar.toggle()),
    collapseSidebar: collapsed => sidebars.forEach(sidebar => sidebar.collapse(collapsed)),
    register(sidebar) {
      sidebars.add(sidebar);
      return () => sidebars.delete(sidebar);
    },
  };
}

export function provideConsoleDashboard(storageKey: string, unit: ConsoleDashboard["unit"]): ConsoleDashboard {
  const dashboard = createConsoleDashboard(storageKey, unit);
  provide(key, dashboard);
  return dashboard;
}

/** The dashboard of the nearest group. Outside a group, a part gets its own, with sizes in percent. */
export function useConsoleDashboard(): ConsoleDashboard {
  return inject(key, () => createConsoleDashboard("dashboard", "%"), true);
}
