import { inject } from "vue";
import type { InjectionKey, Ref } from "vue";
import { sidebarContextError } from "./core.ts";

export interface SidebarContext {
  collapsed: Ref<boolean>;
  openMobile: Ref<boolean>;
  isMobile: Ref<boolean>;
  toggle: () => void;
}

export const sidebarKey: InjectionKey<SidebarContext> = Symbol("vitehub-sidebar");

export function useSidebar(): SidebarContext {
  const context = inject(sidebarKey, null);
  if (!context) throw new Error(sidebarContextError);
  return context;
}
