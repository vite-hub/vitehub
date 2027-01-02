import { isMotionOff } from "./opt-out.ts";
import { prefersReducedMotion } from "./reduced-motion.ts";
import { onEachFrame } from "./spring.ts";

const gap = 14;
const reach = 110;
const reachSq = reach * reach;
const lean = 3;
const powerRate = 0.15;
const dotRate = 0.2;
const tau = Math.PI * 2;

export interface DropFieldOptions {
  /** The files that were dropped on the field. */
  onFiles?: (files: File[], event: DragEvent) => void;
  /** The element that draws the dots. Defaults to the field. Use it when the field covers more than the dots. */
  surface?: HTMLElement;
  /** True when the field takes this drag. Defaults to a drag that carries files. */
  accepts?: (event: DragEvent) => boolean;
}

export interface DropField {
  /** True while a file is over the field. The field also has `data-over` then. */
  readonly over: boolean;
  /** Removes the listeners and the dots. */
  destroy(): void;
}

interface Dot {
  x: number;
  y: number;
  pull: number;
}

const carriesFiles = (event: DragEvent) => [...event.dataTransfer?.types ?? []].includes("Files");

const rate = (perFrame: number, seconds: number) => 1 - (1 - perFrame) ** (seconds * 60);

/**
 * The drop field of docs/design/motion.md: "Files are dragged in". A grid of dots behind the content of `surface` leans
 * toward the dragged file and rests again when it leaves or drops. It wraps the native file drop of `field`: the drag
 * events, `dropEffect`, and `onFiles`. A click or a key that opens a file picker stays with the field's own controls.
 *
 * The dots use `--vh-drop-dot`, or the text color of the surface. Under reduced motion and inside `data-motion="none"`
 * the dots stay still; `data-over` still marks the field, so its colors change.
 */
export function createDropField(field: HTMLElement, options: DropFieldOptions = {}): DropField {
  const surface = options.surface ?? field;
  const accepts = options.accepts ?? carriesFiles;
  const canvas = document.createElement("canvas");
  canvas.dataset.part = "dots";
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, { height: "100%", inset: "0", pointerEvents: "none", position: "absolute", width: "100%", zIndex: "-1" });
  if (getComputedStyle(surface).position === "static") surface.style.position = "relative";
  surface.style.isolation = "isolate";
  surface.prepend(canvas);
  const context = canvas.getContext("2d");

  let dots: Dot[] = [];
  const activeDots: Dot[] = [];
  let width = 0;
  let height = 0;
  let fillStyle = "";
  let fillDirty = true;
  let pointer = { x: -999, y: -999 };
  let over = false;
  let depth = 0;
  let power = 0;
  let stop: (() => void) | undefined;
  const still = () => prefersReducedMotion() || isMotionOff(surface);

  function build(): void {
    width = surface.clientWidth;
    height = surface.clientHeight;
    fillDirty = true;
    dots = [];
    for (let y = gap / 2 + 3; y < height; y += gap) {
      for (let x = gap / 2 + 3; x < width; x += gap) dots.push({ x, y, pull: 0 });
    }
  }

  function draw(seconds: number): boolean {
    if (!context) return false;
    const ratio = devicePixelRatio || 1;
    const targetW = Math.round(width * ratio);
    const targetH = Math.round(height * ratio);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (fillDirty) {
      const style = getComputedStyle(surface);
      fillStyle = style.getPropertyValue("--vh-drop-dot").trim() || style.color;
      fillDirty = false;
    }
    context.fillStyle = fillStyle;
    const target = over ? 1 : 0;
    const quiet = still();
    power += (target - power) * rate(powerRate, seconds);
    const dotStep = rate(dotRate, seconds);
    const px = pointer.x;
    const py = pointer.y;
    let moving = false;
    let hasResting = false;
    activeDots.length = 0;
    for (let i = 0; i < dots.length; i++) {
      const dot = dots[i]!;
      const dx = px - dot.x;
      const dy = py - dot.y;
      const distSq = dx * dx + dy * dy;
      let want = 0;
      if (!quiet && distSq < reachSq) {
        const t = 1 - Math.sqrt(distSq) / reach;
        want = power * t * t;
      }
      if (want === 0 && dot.pull === 0) {
        if (!hasResting) {
          context.globalAlpha = 0.16;
          context.beginPath();
          hasResting = true;
        }
        context.moveTo(dot.x + 0.9, dot.y);
        context.arc(dot.x, dot.y, 0.9, 0, tau);
        continue;
      }
      dot.pull += (want - dot.pull) * dotStep;
      if (dot.pull < 0.001 && want === 0) {
        dot.pull = 0;
        if (!hasResting) {
          context.globalAlpha = 0.16;
          context.beginPath();
          hasResting = true;
        }
        context.moveTo(dot.x + 0.9, dot.y);
        context.arc(dot.x, dot.y, 0.9, 0, tau);
        continue;
      }
      if (Math.abs(want - dot.pull) > 0.002) moving = true;
      if (dot.pull < 0.001) {
        if (!hasResting) {
          context.globalAlpha = 0.16;
          context.beginPath();
          hasResting = true;
        }
        context.moveTo(dot.x + 0.9, dot.y);
        context.arc(dot.x, dot.y, 0.9, 0, tau);
      }
      else activeDots.push(dot);
    }
    if (hasResting) context.fill();
    for (let i = 0; i < activeDots.length; i++) {
      const dot = activeDots[i]!;
      const shift = quiet ? 0 : dot.pull * lean;
      let ox = 0;
      let oy = 0;
      if (shift !== 0) {
        const dx = px - dot.x;
        const dy = py - dot.y;
        const distSq = dx * dx + dy * dy;
        if (distSq > 0) {
          const inv = shift / Math.sqrt(distSq);
          ox = dx * inv;
          oy = dy * inv;
        }
      }
      context.globalAlpha = 0.16 + dot.pull * 0.7;
      context.beginPath();
      context.arc(dot.x + ox, dot.y + oy, 0.9 + dot.pull * 1.9, 0, tau);
      context.fill();
    }
    activeDots.length = 0;
    context.globalAlpha = 1;
    return moving || Math.abs(power - target) > 0.01;
  }

  function kick(): void {
    if (stop) return;
    stop = onEachFrame((seconds) => {
      if (draw(seconds)) return true;
      stop = undefined;
      return false;
    });
  }

  function setOver(next: boolean): void {
    if (next === over) return;
    over = next;
    fillDirty = true;
    if (next) field.dataset.over = "";
    else delete field.dataset.over;
    kick();
  }

  function locate(event: DragEvent): void {
    const box = surface.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  const onEnter = (event: DragEvent) => {
    if (!accepts(event)) return;
    event.preventDefault();
    depth++;
    fillDirty = true;
    locate(event);
    setOver(true);
  };
  const onOver = (event: DragEvent) => {
    if (!accepts(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    locate(event);
    setOver(true);
    kick();
  };
  const onLeave = (event: DragEvent) => {
    if (!accepts(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) setOver(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!accepts(event)) return;
    event.preventDefault();
    depth = 0;
    setOver(false);
    options.onFiles?.([...event.dataTransfer?.files ?? []], event);
  };
  const listeners = new AbortController();
  const { signal } = listeners;
  field.addEventListener("dragenter", onEnter, { signal });
  field.addEventListener("dragover", onOver, { signal });
  field.addEventListener("dragleave", onLeave, { signal });
  field.addEventListener("drop", onDrop, { signal });
  const resize = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        build();
        draw(0);
      })
    : undefined;
  resize?.observe(surface);
  build();
  draw(0);

  return {
    get over() {
      return over;
    },
    destroy() {
      stop?.();
      resize?.disconnect();
      listeners.abort();
      delete field.dataset.over;
      canvas.remove();
    },
  };
}
