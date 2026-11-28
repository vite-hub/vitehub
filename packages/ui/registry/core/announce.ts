const regionSlot = "live-announcer";
const hidden = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0";

function regionFor(element: Element): HTMLElement {
  const container = element.closest<HTMLElement>("[role=dialog], [role=alertdialog]") ?? element.ownerDocument.body;
  for (const child of container.children) {
    if (child instanceof HTMLElement && child.dataset.slot === regionSlot) return child;
  }
  const region = element.ownerDocument.createElement("div");
  region.dataset.slot = regionSlot;
  region.setAttribute("aria-live", "polite");
  region.setAttribute("aria-atomic", "true");
  region.style.cssText = hidden;
  container.append(region);
  return region;
}

export function prepareAnnouncer(element: Element | null | undefined): void {
  if (element) regionFor(element);
}

const clearTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function announce(element: Element | null | undefined, message: string, duration = 2_000): void {
  if (!element) return;
  const region = regionFor(element);
  clearTimeout(clearTimers.get(region));
  region.textContent = "";
  requestAnimationFrame(() => {
    region.textContent = message;
  });
  clearTimers.set(region, setTimeout(() => (region.textContent = ""), duration));
}
