export const sidebarContextError = "useSidebar() needs a <SidebarProvider> above it. Wrap the layout in <SidebarProvider>.";

export function isSidebarShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.key.toLowerCase() !== "b" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  const target = event.composedPath()[0];
  return !(target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]')));
}

export function watchSidebarMobile(onChange: (isMobile: boolean) => void): () => void {
  const query = window.matchMedia("(max-width: 767px)");
  const read = () => onChange(query.matches);
  read();
  query.addEventListener("change", read);
  return () => query.removeEventListener("change", read);
}
