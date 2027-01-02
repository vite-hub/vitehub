import { motionSettings } from "./settings.ts";

type ReducedMotionListener = (reduced: boolean) => void;

const listeners = new Set<ReducedMotionListener>();
let forced: boolean | undefined;
let current = false;

function read(): boolean {
  return forced ?? motionSettings.reduced ?? motionSettings.query?.matches ?? false;
}

function update(): void {
  const next = read();
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener(next);
}

function notify(): void {
  for (const listener of motionSettings.listeners) listener();
}

function watch(): void {
  if (motionSettings.listeners.has(update) || typeof matchMedia !== "function") return;
  if (!motionSettings.query) {
    motionSettings.query = matchMedia("(prefers-reduced-motion: reduce)");
    motionSettings.query.addEventListener?.("change", notify);
  }
  motionSettings.listeners.add(update);
  current = read();
}

/**
 * True when the person asked for less motion. It follows the system setting live. Under it, nothing travels,
 * stretches, or wobbles: springs jump to their target, and helpers use a 150ms crossfade.
 */
export function prefersReducedMotion(): boolean {
  watch();
  return read();
}

/** Calls `listener` each time reduced motion turns on or off. Returns a function that stops it. */
export function onReducedMotionChange(listener: ReducedMotionListener): () => void {
  watch();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Sets reduced motion on or off whatever the system setting is, such as from an app setting or a test page. `undefined`
 * follows the system setting again. Every other copy of this module on the page follows it too, such as the one that a
 * registry item installs, unless that copy has a setting of its own.
 */
export function forceReducedMotion(reduced: boolean | undefined): void {
  watch();
  forced = reduced;
  motionSettings.reduced = reduced;
  notify();
  update();
}
