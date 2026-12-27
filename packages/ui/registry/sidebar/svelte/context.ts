import { getContext, setContext } from "svelte";
import { sidebarContextError } from "../core.ts";

export interface SidebarContext {
  collapsed: boolean;
  openMobile: boolean;
  readonly isMobile: boolean;
  toggle: () => void;
}

const key = Symbol("vitehub-sidebar");

export function setSidebar(context: SidebarContext): void {
  setContext(key, context);
}

export function useSidebar(): SidebarContext {
  const context: SidebarContext | undefined = getContext(key);
  if (!context) throw new Error(sidebarContextError);
  return context;
}
