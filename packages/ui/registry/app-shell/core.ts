import type { AppShellItem } from "./types.ts";

type Click = Pick<MouseEvent, "defaultPrevented" | "button" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "currentTarget">;

export function hasCurrent(item: AppShellItem, current: string | undefined): boolean {
  return current !== undefined && (item.children?.some((child) => child.href === current) ?? false);
}

export function leavesPage(event: Click, href: string | undefined): boolean {
  if (href === undefined || event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.currentTarget;
  return !(target instanceof HTMLAnchorElement && (target.hasAttribute("download") || (target.target && target.target.toLowerCase() !== "_self")));
}
