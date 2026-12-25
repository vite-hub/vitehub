import { DETAILS_WIDTH, LANE_MAX_WIDTH } from "./layout.ts";
import type { AgentSessionWorkEntry } from "./types.ts";

const FOLD_LINES = 14;
const FOLD_CHARACTERS = 900;
const INLINE_ROOM = LANE_MAX_WIDTH + DETAILS_WIDTH + 72;
const PLACED_STYLES = ["inset-block-end", "inset-block-start", "inset-inline-end", "inset-inline-start", "margin", "max-height"];

export const isLongMessage = (text: string): boolean => text.length > FOLD_CHARACTERS || text.split("\n").length > FOLD_LINES;
export const detailsFitInline = (width: number): boolean => width >= INLINE_ROOM;
export const stepsLabel = (count: number): string => `${count} ${count === 1 ? "step" : "steps"}`;
export const failedSteps = (entries: readonly AgentSessionWorkEntry[]): number => entries.filter(entry => entry.status === "error").length;

export function toggled(ids: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function popoverOpened(event: Event): boolean {
  return "newState" in event && event.newState === "open";
}

export function surfaceForShortcut<Surface extends { shortcut?: string }>(surfaces: readonly Surface[], key: string): Surface | undefined {
  return surfaces.find(item => item.shortcut?.toLowerCase() === key.toLowerCase());
}

export interface DetailsCardHost {
  body: () => HTMLElement | null;
  card: () => HTMLElement | null;
  measured: (width: number) => void;
}

export function createDetailsCard(host: DetailsCardHost) {
  let following = false;
  let followFrame = 0;
  let checkFrame = 0;
  const inset = () => 0.75 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

  function place() {
    const card = host.card();
    const box = host.body()?.getBoundingClientRect();
    if (!card || !box) return;
    const end = getComputedStyle(card).direction === "rtl" ? box.left : document.documentElement.clientWidth - box.right;
    Object.assign(card.style, {
      insetBlockEnd: "auto",
      insetBlockStart: `${box.top}px`,
      insetInlineEnd: `${end + inset()}px`,
      insetInlineStart: "auto",
      margin: "0",
      maxHeight: `${box.height - inset()}px`,
    });
  }

  function followSoon() {
    if (!followFrame) followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      place();
    });
  }

  function stop() {
    cancelAnimationFrame(checkFrame);
    checkFrame = 0;
    if (!following) return;
    following = false;
    cancelAnimationFrame(followFrame);
    followFrame = 0;
    window.removeEventListener("scroll", followSoon, true);
    window.removeEventListener("resize", followSoon);
    for (const name of PLACED_STYLES) host.card()?.style.removeProperty(name);
  }

  function check() {
    checkFrame = 0;
    const card = host.card();
    const box = host.body()?.getBoundingClientRect();
    if (following || !card || !box || !card.matches(":popover-open")) return;
    const at = card.getBoundingClientRect();
    const endGap = getComputedStyle(card).direction === "rtl" ? at.left - box.left : box.right - at.right;
    if (Math.abs(at.top - box.top) < 1 && Math.abs(endGap - inset()) < 1) return;
    following = true;
    place();
    window.addEventListener("scroll", followSoon, { capture: true, passive: true });
    window.addEventListener("resize", followSoon, { passive: true });
  }

  return {
    stop,
    mount() {
      const observer = new ResizeObserver(() => {
        host.measured(host.body()?.clientWidth ?? 0);
        if (following) followSoon();
      });
      const body = host.body();
      if (body) observer.observe(body);
      return () => {
        observer.disconnect();
        stop();
      };
    },
    toggled(open: boolean) {
      if (!open) return stop();
      cancelAnimationFrame(checkFrame);
      checkFrame = requestAnimationFrame(check);
    },
  };
}
