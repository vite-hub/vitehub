import { cubicBezier, easeOut, playTween } from "./helpers/tween.ts";
import { isMotionOff } from "./opt-out.ts";
import { prefersReducedMotion } from "./reduced-motion.ts";
import { createSpring, onEachFrame, springs } from "./spring.ts";

const svgNs = "http://www.w3.org/2000/svg";
const height = 8;
const rail = 2;
const bar = 4;
const bulge = 4;
const headWidth = 10;
const waveWidth = 36;
const waveSpeed = 260;
const settleRate = 3;
const tickEasing = cubicBezier(0.6, 0, 0.2, 1);
const tickPath = "M5 12.5l4.5 4.5L19 7.5";

export type ProgressPhase = "idle" | "fill" | "wave" | "done";

export interface ProgressOptions {
  /** The accessible name of the bar, such as "Upload cover.png". */
  label?: string;
}

export interface Progress {
  readonly phase: ProgressPhase;
  /**
   * A fraction from 0 to 1 fills the bar, with a head at its end. `null` shows the wave: work runs with no known
   * total, such as a server that makes previews after the upload.
   */
  set(value: number | null): void;
  /** The work is done: the bar fills, its head or wave flattens, and a dot draws into a check. */
  done(): void;
  /** Back to an empty bar. */
  reset(): void;
  /** Stops the motion and removes what the helper added. */
  destroy(): void;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string>): SVGElementTagNameMap[K] {
  const element = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function fmt2(value: number): string {
  const scaled = Math.round(value * 100);
  if (scaled < 0) return value.toFixed(2);
  const whole = (scaled / 100) | 0;
  const frac = scaled - whole * 100;
  return frac < 10 ? `${whole}.0${frac}` : `${whole}.${frac}`;
}

function flatLine(x0: number, x1: number, weight: number): string {
  if (x1 < x0) return "";
  const y = height / 2;
  const half = weight / 2;
  const r = fmt2(half);
  const sx = fmt2(x0);
  const ex = fmt2(x1);
  const topY = fmt2(y - half);
  const botY = fmt2(y + half);
  if (x1 - x0 <= 0.01) {
    return `M${sx} ${topY}A${r} ${r} 0 0 1 ${sx} ${botY}L${sx} ${botY}A${r} ${r} 0 0 1 ${sx} ${topY}Z`;
  }
  return `M${sx} ${topY}L${ex} ${topY}A${r} ${r} 0 0 1 ${ex} ${botY}L${sx} ${botY}A${r} ${r} 0 0 1 ${sx} ${topY}Z`;
}

function bulgeLine(x0: number, x1: number, base: number, amp: number, center: number, sigma: number): string {
  if (x1 < x0) return "";
  if (amp <= 0) return flatLine(x0, x1, base);
  const radius = 3.5 * sigma;
  const lo = center - radius;
  const hi = center + radius;
  if (hi <= x0 || lo >= x1) return flatLine(x0, x1, base);

  const y = height / 2;
  const baseHalf = base / 2;
  const topBase = fmt2(y - baseHalf);
  const botBase = fmt2(y + baseHalf);
  const sampleStart = Math.max(x0, lo);
  const sampleEnd = Math.min(x1, hi);
  const invSigma = 1 / sigma;
  const top: string[] = [];
  const bottom: string[] = [];

  const pushSample = (x: number) => {
    const d = (x - center) * invSigma;
    const half = (base + amp * Math.exp(-(d * d))) / 2;
    const xs = fmt2(x);
    top.push(`${xs} ${fmt2(y - half)}`);
    bottom.push(`${xs} ${fmt2(y + half)}`);
  };

  if (sampleStart > x0) {
    const xs = fmt2(x0);
    top.push(`${xs} ${topBase}`);
    bottom.push(`${xs} ${botBase}`);
  }
  for (let x = sampleStart; x < sampleEnd - 0.01; x += 1.5) pushSample(x);
  pushSample(sampleEnd);
  if (sampleEnd < x1) {
    const xs = fmt2(x1);
    top.push(`${xs} ${topBase}`);
    bottom.push(`${xs} ${botBase}`);
  }
  bottom.reverse();

  const startD = (x0 - center) * invSigma;
  const endD = (x1 - center) * invSigma;
  const start = sampleStart > x0 ? baseHalf : (base + amp * Math.exp(-(startD * startD))) / 2;
  const end = sampleEnd < x1 ? baseHalf : (base + amp * Math.exp(-(endD * endD))) / 2;
  const rEnd = fmt2(end);
  const rStart = fmt2(start);
  return `M${top.join("L")}A${rEnd} ${rEnd} 0 0 1 ${bottom[0]}L${bottom.join("L")}A${rStart} ${rStart} 0 0 1 ${top[0]}Z`;
}

/**
 * The progress helper of docs/design/motion.md: "Work runs". It draws into `host`: a bar with a head while it fills, a
 * wave while it processes with no known total, and a dot that draws into a check when the work is done.
 *
 * The host gets `role="progressbar"` with `aria-valuenow` from 0 to 100, no `aria-valuenow` during the wave, and
 * `data-phase`. The bar uses `currentColor`, and the rail `--vh-progress-rail` or the Nuxt UI accented border color.
 * Under reduced motion the bar jumps to its value, there is no head or wave, and the check cross-fades in 150ms. Inside
 * `data-motion="none"` the bar jumps and the check shows at once.
 */
export function createProgress(host: HTMLElement, options: ProgressOptions = {}): Progress {
  const chart = svg("svg", { "aria-hidden": "true", "data-part": "bar", height: String(height), preserveAspectRatio: "none" });
  const railPath = svg("path", { "data-part": "rail", fill: "var(--vh-progress-rail, var(--ui-border-accented, color-mix(in oklch, currentColor 20%, transparent)))" });
  const fillPath = svg("path", { "data-part": "fill", fill: "currentColor" });
  chart.append(railPath, fillPath);
  const check = svg("svg", { "aria-hidden": "true", "data-part": "check", fill: "none", stroke: "currentColor", "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-width": "2", viewBox: "0 0 24 24" });
  const dot = svg("circle", { cx: "12", cy: "12", fill: "currentColor", r: "0", stroke: "none" });
  const tick = svg("path", { d: tickPath, pathLength: "1", "stroke-dasharray": "1", "stroke-dashoffset": "1" });
  check.append(dot, tick);
  Object.assign(chart.style, { display: "block", flex: "1 1 auto", minWidth: "0", overflow: "visible", width: "100%" });
  Object.assign(check.style, { flex: "none", height: "18px", width: "18px" });
  if (!host.style.display) Object.assign(host.style, { alignItems: "center", display: "flex", gap: "8px" });
  host.append(chart, check);
  host.setAttribute("role", "progressbar");
  host.setAttribute("aria-valuemin", "0");
  host.setAttribute("aria-valuemax", "100");
  if (options.label && !host.hasAttribute("aria-label")) host.setAttribute("aria-label", options.label);

  let phase: ProgressPhase = "idle";
  let width = chart.clientWidth;
  let drawnWidth = -1;
  let wave = -40;
  let flat = 0;
  let stopWave: (() => void) | undefined;
  let stopTimeline: Array<() => void> = [];
  const still = () => prefersReducedMotion() || isMotionOff(host);
  const end = createSpring(0, () => draw(), springs.snappy);

  function draw(): void {
    const x0 = 2;
    const x1 = Math.max(x0, width - 2);
    if (width !== drawnWidth) {
      drawnWidth = width;
      chart.setAttribute("viewBox", `0 0 ${Math.max(1, width)} ${height}`);
      railPath.setAttribute("d", flatLine(x0, x1, rail));
    }
    const shape = still() ? 0 : 1 - flat;
    if (phase === "wave" || (phase === "done" && flat < 1 && stopWave)) {
      fillPath.setAttribute("d", shape <= 0 ? flatLine(x0, x1, bar) : bulgeLine(x0, x1, bar, bulge * shape, wave, waveWidth));
      return;
    }
    if (phase === "idle") {
      fillPath.setAttribute("d", "");
      return;
    }
    const head = Math.max(x0, x0 + (x1 - x0) * Math.max(0, Math.min(1, end.value)));
    fillPath.setAttribute("d", shape <= 0 ? flatLine(x0, head, bar) : bulgeLine(x0, head, bar, bulge * shape, head - headWidth, headWidth));
  }

  function setPhase(next: ProgressPhase): void {
    phase = next;
    host.dataset.phase = next;
    host.setAttribute("aria-busy", String(next === "fill" || next === "wave"));
  }

  function stopAll(): void {
    stopWave?.();
    stopWave = undefined;
    for (const stop of stopTimeline) stop();
    stopTimeline = [];
  }

  function startWave(): void {
    if (stopWave || still()) return;
    wave = -40;
    stopWave = onEachFrame((seconds) => {
      if (phase === "done") {
        flat = Math.min(1, flat + seconds * settleRate);
        wave += waveSpeed * seconds;
        draw();
        if (flat < 1) return true;
        end.set(1);
        stopWave = undefined;
        draw();
        drawCheck();
        return false;
      }
      wave = -40 + ((wave + 40 + waveSpeed * seconds) % (width + 80));
      draw();
      return true;
    });
  }

  function clearCheck(): void {
    dot.setAttribute("r", "0");
    tick.setAttribute("stroke-dashoffset", "1");
    check.style.opacity = "";
  }

  function drawCheck(): void {
    if (isMotionOff(host)) {
      tick.setAttribute("stroke-dashoffset", "0");
      return;
    }
    if (prefersReducedMotion()) {
      check.style.opacity = "0";
      tick.setAttribute("stroke-dashoffset", "0");
      const fade = playTween(0.15, p => (check.style.opacity = p.toFixed(3)));
      stopTimeline.push(fade.stop);
      return;
    }
    const grow = playTween(0.32, (p) => {
      dot.setAttribute("r", (p <= 0.5 ? 7 * p : 3.5 - 3 * (p - 0.5)).toFixed(3));
    }, easeOut);
    stopTimeline.push(grow.stop);
    void grow.done.then((completed) => {
      if (!completed) return;
      const shrink = playTween(0.12, p => dot.setAttribute("r", (2 - 2 * p).toFixed(3)));
      const draw = playTween(0.32, p => tick.setAttribute("stroke-dashoffset", (1 - p).toFixed(4)), tickEasing);
      stopTimeline.push(shrink.stop, draw.stop);
    });
  }

  function settleFill(): void {
    if (still()) {
      flat = 1;
      draw();
      drawCheck();
      return;
    }
    const wait = onEachFrame(() => {
      if (end.active) return true;
      const flatten = playTween(1 / settleRate, (p) => {
        flat = p;
        draw();
      });
      stopTimeline.push(flatten.stop);
      void flatten.done.then(completed => completed && drawCheck());
      return false;
    });
    stopTimeline.push(wait);
  }

  const resize = typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
        const next = entries[0]?.contentRect?.width || chart.clientWidth;
        if (next > 0 && next !== width) {
          width = next;
          draw();
        }
      })
    : undefined;
  resize?.observe(chart);
  setPhase("idle");
  draw();

  return {
    get phase() {
      return phase;
    },
    set(value) {
      if (phase === "done") {
        stopAll();
        clearCheck();
        flat = 0;
      }
      if (value === null) {
        host.removeAttribute("aria-valuenow");
        setPhase("wave");
        startWave();
        draw();
        return;
      }
      const fraction = Math.max(0, Math.min(1, value));
      host.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
      if (phase === "wave") {
        stopWave?.();
        stopWave = undefined;
      }
      if (phase !== "fill") setPhase("fill");
      if (still()) end.set(fraction);
      else end.to(fraction);
    },
    done() {
      if (phase === "done") return;
      host.setAttribute("aria-valuenow", "100");
      const fromWave = phase === "wave" && stopWave !== undefined;
      setPhase("done");
      flat = 0;
      if (fromWave) return;
      if (still()) end.set(1);
      else end.to(1);
      settleFill();
    },
    reset() {
      stopAll();
      clearCheck();
      flat = 0;
      end.set(0);
      host.setAttribute("aria-valuenow", "0");
      setPhase("idle");
      draw();
    },
    destroy() {
      stopAll();
      end.stop();
      resize?.disconnect();
      chart.remove();
      check.remove();
    },
  };
}
