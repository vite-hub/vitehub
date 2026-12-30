import { prefersReducedMotion } from "../reduced-motion.ts";
import { panelAttribute, panelSync, writeMotionStyle } from "../registry.ts";
import type { MotionEffect, MotionRoot } from "../registry.ts";
import { createSpring } from "../spring.ts";
import type { Spring } from "../spring.ts";

interface Resize {
  spring: Spring;
  frame: number;
}

interface RootTracker {
  track(element: HTMLElement): void;
  untrack(element: HTMLElement): void;
  prune(): void;
}

const resizeSpring = { stiffness: 420, damping: 30 };
const panelSelector = `[${panelAttribute}]`;
const resizes = new WeakMap<HTMLElement, Resize>();
const widths = new WeakMap<HTMLElement, number>();
const tracking = new WeakMap<HTMLElement, number>();
const rootTrackers = new Set<RootTracker>();
const unit = 100;

function stopResize(element: HTMLElement): void {
  const spring = resizes.get(element)?.spring;
  if (!spring?.active) return;
  spring.stop();
  writeMotionStyle(element, { width: null });
}

function watchPanels(root: MotionRoot): () => void {
  const panels = new Set<HTMLElement>();
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (target instanceof HTMLElement && panels.has(target) && !resizes.get(target)?.spring.active) {
        widths.set(target, target.getBoundingClientRect().width);
      }
    }
  });
  function track(element: HTMLElement): void {
    if (panels.has(element) || !root.contains(element) || !element.matches(panelSelector)) return;
    panels.add(element);
    const count = tracking.get(element) ?? 0;
    if (count === 0) widths.set(element, element.getBoundingClientRect().width);
    tracking.set(element, count + 1);
    resize.observe(element, { box: "border-box" });
  }
  function untrack(element: HTMLElement): void {
    if (!panels.delete(element)) return;
    resize.unobserve(element);
    const count = tracking.get(element) ?? 1;
    if (count > 1) {
      tracking.set(element, count - 1);
      return;
    }
    tracking.delete(element);
    stopResize(element);
    widths.delete(element);
  }
  const tracker: RootTracker = {
    track,
    untrack,
    prune() {
      for (const element of panels) {
        if (!root.contains(element) || !element.matches(panelSelector)) untrack(element);
      }
    },
  };
  rootTrackers.add(tracker);
  if (root instanceof HTMLElement) track(root);
  for (const element of root.querySelectorAll<HTMLElement>(panelSelector)) track(element);
  return () => {
    rootTrackers.delete(tracker);
    for (const element of panels) untrack(element);
    resize.disconnect();
  };
}

function syncPanels(target?: HTMLElement): void {
  if (target) {
    const matched = target.matches(panelSelector);
    for (const tracker of rootTrackers) {
      if (matched) tracker.track(target);
      else tracker.untrack(target);
    }
    return;
  }
  for (const tracker of rootTrackers) tracker.prune();
}

function frameOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  if (style.boxSizing === "border-box") return 0;
  return [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth].reduce((sum, value) => sum + Number.parseFloat(value), 0);
}

function write(element: HTMLElement, resize: Resize): void {
  writeMotionStyle(element, { width: `${resize.spring.value * unit - resize.frame}px` });
}

export const panel: MotionEffect = Object.assign({
  name: "panel",
  selector: panelSelector,
  watch: watchPanels,
  enter(element: HTMLElement) {
    for (const tracker of rootTrackers) tracker.track(element);
  },
  state(element: HTMLElement) {
    let resize = resizes.get(element);
    const from = resize?.spring.active ? resize.spring.value * unit : widths.get(element);
    if (resize?.spring.active) writeMotionStyle(element, { width: null });
    const to = element.getBoundingClientRect().width;
    widths.set(element, to);
    if (from === undefined || prefersReducedMotion() || Math.abs(to - from) < 0.5) {
      stopResize(element);
      return;
    }
    if (!resize) {
      const current: Resize = {
        frame: 0,
        spring: createSpring(from / unit, (width, velocity) => {
          if (velocity === 0 && width === current.spring.target) writeMotionStyle(element, { width: null });
          else write(element, current);
        }, resizeSpring),
      };
      resize = current;
      resizes.set(element, resize);
    }
    resize.frame = frameOf(element);
    if (!resize.spring.active) resize.spring.set(from / unit);
    resize.spring.to(to / unit);
    if (resize.spring.active) write(element, resize);
  },
}, { [panelSync]: syncPanels });
