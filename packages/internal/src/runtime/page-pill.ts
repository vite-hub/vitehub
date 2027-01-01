/**
 * The page pill: the dark glass bar that docks to an edge of the page, collapses to the ViteHub hexagon, and moves where
 * its mark is dragged. ViteHub's page tools draw theirs with it, and `vite-hub/page/pill.js` ships it as a browser script
 * for other tools that put a bar on someone's page, such as Drop's review toolbar, so both behave the same.
 *
 * This file runs only in the browser. It imports only the shared button styles and the motion layer of
 * `@vite-hub/ui/motion/core` with the one effect that it runs, the press, so it bundles on its own and stays small.
 */
import { createMotionList, createSpring, getMotionSlowFactor, installMotion, prefersReducedMotion, pressEffect, springs, writeMotionStyle } from "@vite-hub/ui/motion/core"

import { viteHubPillButtonStyles, viteHubPillNoticeColor } from "./page-tools-shared.ts"
import { keepViteHubPageToolAboveTopLayer } from "./page-top-layer.ts"

import type { ViteHubPageToolsDock, ViteHubPageToolsEdge } from "./page-tools-window.ts"

/**
 * The effects of the motion layer that the pill runs: the press of each button. Only the press goes in its bundle. A
 * page tool that adds more to the pill, such as a tab that comes out from under the bar, installs that effect too.
 */
export const viteHubPillMotion = { effects: [pressEffect] }

type ClipPoints = Array<[string, string]>
const barPoints: ClipPoints = [
  ["0px", "6px"], ["6px", "0px"], ["calc(100% - 6px)", "0px"], ["100%", "6px"], ["100%", "50%"], ["100%", "50%"],
  ["100%", "calc(100% - 6px)"], ["calc(100% - 6px)", "100%"], ["6px", "100%"], ["0px", "calc(100% - 6px)"], ["0px", "50%"], ["0px", "50%"],
]
const around = (points: Array<[number, number]>): ClipPoints => points.map(([x, y]) => [`calc(50% + var(--vitehub-hex-w) * ${x})`, `calc(50% + var(--vitehub-hex-h) * ${y})`])
const hexagonPoints = around([
  [-0.28, -0.453], [-0.208, -0.5], [0.208, -0.5], [0.28, -0.453], [0.488, -0.047], [0.488, 0.047],
  [0.28, 0.453], [0.208, 0.5], [-0.208, 0.5], [-0.28, 0.453], [-0.488, 0.047], [-0.488, -0.047],
])
const markBoxPoints = around([[-0.5, -0.5], [-0.5, -0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0], [0.5, 0], [0.5, 0.5], [0.5, 0.5], [-0.5, 0.5], [-0.5, 0.5], [-0.5, 0], [-0.5, 0]])
const polygon = (points: ClipPoints) => `polygon(${points.map(([x, y]) => `${x} ${y}`).join(",")})`
function between(from: ClipPoints, to: ClipPoints, amount: number): string {
  const a = (1 - amount).toFixed(4)
  const b = amount.toFixed(4)
  return polygon(from.map(([x, y], index) => [`calc(${x} * ${a} + ${to[index]![0]} * ${b})`, `calc(${y} * ${a} + ${to[index]![1]} * ${b})`]))
}
/** The ViteHub mark, a hexagon with soft corners, in a 20 by 18 box. */
export const viteHubPageMarkPath = "M19.734 8.156 15.576.844A1.66 1.66 0 0 0 14.135 0H5.819C5.226 0 4.677.32 4.38.844L.222 8.156a1.71 1.71 0 0 0 0 1.688l4.158 7.312c.297.523.846.844 1.439.844h8.316c.593 0 1.142-.32 1.438-.844l4.158-7.312c.3-.523.3-1.165.003-1.688Z"
const pillBar = polygon(barPoints)
const pillHexagon = polygon(hexagonPoints)
const pillMarkBox = polygon(markBoxPoints)
const along = (size: string) => `calc(var(--start) + ${size} / 2 + (100% - var(--start) - var(--end) - ${size}) * var(--at) / 100)`
/** The pill's styles. A pill of its own, such as the small mark that stays when the tools are off, can reuse them. */
export const viteHubPagePillStyles: string = `:host{all:initial;position:fixed;z-index:2147483001;pointer-events:none;filter:drop-shadow(var(--vitehub-pill-shadow));color-scheme:dark;font:500 12px/1 ui-sans-serif,system-ui,sans-serif;color:#d4d4d4;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;--vitehub-pill-text:#d4d4d4;--vitehub-pill-strong:#fafafa;--vitehub-pill-muted:#a3a3a3;--vitehub-pill-hover:rgb(255 255 255/8%);--vitehub-pill-on:#fafafa;--vitehub-pill-on-text:#0a0a0a;--vitehub-pill-line:rgb(255 255 255/12%);--vitehub-pill-surface:#111;--vitehub-pill-glass:rgb(17 17 17/92%);--vitehub-pill-radius:12px;--vitehub-pill-shadow:0 8px 24px rgb(0 0 0/25%);--vitehub-pill-notice:${viteHubPillNoticeColor};--vitehub-pill-mark:rgb(32 32 32/94%);--vitehub-pill-mark-hover:rgb(52 52 52/94%);--vitehub-pill-mark-line:#9e9e9e;--vitehub-pill-flow:row;--vitehub-hex-h:20px;--vitehub-hex-w:calc(var(--vitehub-hex-h) * 10 / 9);--vitehub-pill-fade:opacity 160ms ease-out 80ms,visibility 0s;--vitehub-pill-fade-end:opacity 160ms ease-out 120ms,visibility 0s;--at:50;--margin:16px;--safe-top:env(safe-area-inset-top,0px);--safe-right:env(safe-area-inset-right,0px);--safe-bottom:env(safe-area-inset-bottom,0px);--safe-left:env(safe-area-inset-left,0px)}
:host([page-tone=dark]){--vitehub-pill-mark:rgb(250 250 250/94%);--vitehub-pill-mark-hover:rgb(229 229 229/94%);--vitehub-pill-mark-line:#525252}
:host([page-tone=mixed]){--vitehub-pill-mark:#737373;--vitehub-pill-mark-hover:#808080;--vitehub-pill-mark-line:#737373}
:host([collapsed]){--margin:2px;--vitehub-pill-fade:opacity 80ms ease-out,visibility 0s 80ms;--vitehub-pill-fade-end:opacity 40ms ease-out,visibility 0s 40ms}
:host(:is([edge=top],[edge=bottom])){left:${along("0px")};width:max-content;--start:max(var(--margin),var(--safe-left));--end:max(var(--margin),var(--safe-right));--x:calc(var(--at) * -1%)}
:host(:is([edge=left],[edge=right])){top:${along("0px")};--start:max(var(--margin),var(--safe-top));--end:max(var(--margin),var(--safe-bottom));--y:calc(var(--at) * -1%);--vitehub-pill-flow:column;--vitehub-pill-justify:flex-start}
:host([edge=bottom]){bottom:max(16px,var(--safe-bottom))}
:host([edge=top]){top:max(16px,var(--safe-top))}
:host([edge=right]){right:max(16px,var(--safe-right))}
:host([edge=left]){left:max(16px,var(--safe-left))}
:host([collapsed]:is([edge=top],[edge=bottom])){left:${along("var(--vitehub-hex-w)")};--x:-50%}
:host([collapsed]:is([edge=left],[edge=right])){top:${along("var(--vitehub-hex-h)")};--y:-50%}
:host([collapsed][edge=bottom]){bottom:calc(max(2px,var(--safe-bottom)) + var(--vitehub-hex-h) / 2);--y:50%}
:host([collapsed][edge=top]){top:calc(max(2px,var(--safe-top)) + var(--vitehub-hex-h) / 2);--y:-50%}
:host([collapsed][edge=right]){right:calc(max(2px,var(--safe-right)) + var(--vitehub-hex-w) / 2);--x:50%}
:host([collapsed][edge=left]){left:calc(max(2px,var(--safe-left)) + var(--vitehub-hex-w) / 2);--x:-50%}
:host{transform:translate(var(--x,0),var(--y,0))}
:host([dragging]){transition:none;cursor:grabbing;user-select:none;-webkit-user-select:none}
div{position:relative;box-sizing:border-box;max-width:calc(100vw - 32px);max-height:calc(100dvh - 32px);overflow:auto;scrollbar-width:none;display:flex;flex-direction:var(--vitehub-pill-flow);align-items:center;gap:8px;padding:4px;border:1px solid var(--vitehub-pill-line);border-radius:var(--vitehub-pill-radius);background:var(--vitehub-pill-glass);pointer-events:auto;clip-path:${pillBar};transition:background-color 150ms ease-out}
:host(:is([edge=left],[edge=right])) div{display:grid;grid-template-columns:auto 1fr;align-items:stretch;gap:8px 2px}
:host([collapsed]) div{clip-path:${pillHexagon};background-color:var(--vitehub-pill-mark)}
@media(hover:hover){:host([collapsed]) div:hover{background-color:var(--vitehub-pill-mark-hover)}}
:host([collapsed]:not([folding],[fold=mark])) div{clip-path:${pillMarkBox};background-color:transparent;border-color:transparent}
.pill-hexagon{display:none;position:absolute;left:50%;top:50%;translate:-50% -50%;width:var(--vitehub-hex-w);height:var(--vitehub-hex-h);pointer-events:none;fill:var(--vitehub-pill-mark)}
.pill-hexagon path{clip-path:path("${viteHubPageMarkPath}") view-box;stroke:var(--vitehub-pill-mark-line)}
:host([collapsed]:not([folding],[fold=mark])) .pill-hexagon{display:block}
@media(hover:hover){div:hover>.pill-hexagon{fill:var(--vitehub-pill-mark-hover)}}
:host([dragging]) div{transition:none}
::slotted(*){flex-shrink:0;display:flex;flex-direction:var(--vitehub-pill-flow);align-items:center;gap:2px;transition:var(--vitehub-pill-fade)}
:host(:is([edge=left],[edge=right])) ::slotted(*){grid-column:1/-1;align-items:stretch}
::slotted([hidden]){display:none!important}
:host([collapsed]) ::slotted(*),:host([collapsed]) .exit{opacity:0;visibility:hidden}
.page-bar{position:absolute;bottom:0;width:0;height:var(--vitehub-page-bar,0px);visibility:hidden;pointer-events:none}
.tabs{position:absolute;display:flex;width:max-content;height:max-content;max-width:calc(100vw - max(16px,var(--safe-left)) - max(16px,var(--safe-right)));max-height:calc(100dvh - max(16px,var(--safe-top)) - max(16px,var(--safe-bottom)));gap:4px;overflow:auto;pointer-events:auto}
:host([collapsed]) .tabs{visibility:hidden}
:host(:is([edge=top],[edge=bottom])) .tabs{left:calc(var(--at) * 1%);translate:calc(var(--at) * -1%) 0;max-height:calc(100dvh - max(16px,var(--safe-top)) - max(16px,var(--safe-bottom)) - 100%)}
:host(:is([edge=left],[edge=right])) .tabs{top:calc(var(--at) * 1%);translate:0 calc(var(--at) * -1%);max-width:calc(100vw - max(16px,var(--safe-left)) - max(16px,var(--safe-right)) - 100%);flex-direction:column}
:host([edge=bottom]) .tabs{bottom:100%;align-items:safe flex-end}
:host([edge=top]) .tabs{top:100%;align-items:flex-start}
:host([edge=left]) .tabs{left:100%;align-items:flex-start}
:host([edge=right]) .tabs{right:100%;align-items:safe flex-end}
::slotted([slot=tab]){padding:4px;border:1px solid var(--vitehub-pill-line);background:var(--vitehub-pill-glass);pointer-events:auto}
:host([edge=bottom]) ::slotted([slot=tab]){border-bottom:0;border-radius:var(--vitehub-pill-radius) var(--vitehub-pill-radius) 0 0}
:host([edge=top]) ::slotted([slot=tab]){border-top:0;border-radius:0 0 var(--vitehub-pill-radius) var(--vitehub-pill-radius)}
:host([edge=left]) ::slotted([slot=tab]){border-left:0;border-radius:0 var(--vitehub-pill-radius) var(--vitehub-pill-radius) 0}
:host([edge=right]) ::slotted([slot=tab]){border-right:0;border-radius:var(--vitehub-pill-radius) 0 0 var(--vitehub-pill-radius)}
.notice{position:absolute;left:50%;top:50%;width:8px;height:8px;margin:-4px;border-radius:50%;background:var(--vitehub-pill-notice);box-shadow:0 0 0 2px var(--vitehub-pill-surface);translate:calc(var(--vitehub-hex-w) * var(--notice-x,.3)) calc(var(--vitehub-hex-h) * var(--notice-y,-.4));opacity:0;pointer-events:none;transition:opacity 150ms ease-out}
:host([edge=top]) .notice{--notice-y:.4}
:host([edge=right]) .notice{--notice-x:-.3}
:host([collapsed][notice]:not([folding],[keyboard])) .notice{opacity:1}
${viteHubPillButtonStyles}
button{flex-shrink:0;padding:0;justify-content:center}
.exit{position:sticky;right:0;bottom:0;transition:background-color 150ms,color 150ms,var(--vitehub-pill-fade-end)}
:host(:is([edge=left],[edge=right])) .mark{justify-self:start}
:host(:is([edge=left],[edge=right])) .exit{grid-area:1/2;justify-self:end;top:0;bottom:auto}
.mark{position:sticky;left:0;top:0;z-index:1;cursor:grab}
:host([dragging]) .mark{cursor:grabbing}
.mark,.mark[aria-expanded=true]{background:none;color:var(--vitehub-pill-strong)}
@media(hover:hover){.mark:hover{background:var(--vitehub-pill-hover)}}
.mark svg{width:16px;height:16px;transition:opacity 160ms ease-out 120ms}
:host([collapsed]) .mark svg{opacity:0;transform:scale(.6);transition-duration:40ms;transition-delay:0s}
:host([collapsed]) .mark:is(:hover,:active){background:none}
:host([collapsed]) .mark{transform:translate(var(--vitehub-mark-x,0),var(--vitehub-mark-y,0))}
:host([collapsed]) .mark::before{content:"";position:absolute;inset:-8px}
:host([fold=mark]){transition:filter 240ms ease-out}
:host([fold=mark][collapsed]){filter:drop-shadow(0 1px 2px rgb(0 0 0/25%))}
:host([fold=mark]:not([dragging])) div{transition:background-color 120ms ease-out,border-color 120ms ease-out}
:host([fold=mark][collapsed]) div,:host([fold=mark][collapsed]) div:hover{clip-path:${pillMarkBox};background-color:transparent;border-color:transparent}
:host([fold=mark]) .mark{transition:background-color 150ms ease-out,color 150ms ease-out}
:host([fold=mark]) .mark svg{transition:none}
:host([fold=mark][collapsed]) .mark svg{opacity:1;transform:scale(1.5)}
:host([keyboard]) [role=toolbar]{opacity:0;visibility:hidden;transition:opacity 120ms ease-out,visibility 0s 120ms}
@media(any-pointer:coarse){:host{--vitehub-hex-h:40px}:host([fold=mark][collapsed]) .mark svg{transform:scale(2.5)}}
@media(prefers-reduced-motion:reduce){:host,:host([keyboard]) [role=toolbar],div,::slotted(*),.exit,.notice,.mark svg,:host([fold=mark]) :is(div,.mark){transition:none}}`

/**
 * Calls `change` when the soft keyboard opens or closes. On a touch screen, a height much shorter than the tallest
 * height at this width indicates a keyboard. Undo the viewport scale so that pinch zoom alone does not count and
 * focus zoom does not hide a keyboard resize. The pill's tabs stay because they may hold the active field.
 */
export function watchViteHubPageKeyboard(change: (open: boolean) => void, signal: AbortSignal): void {
  const viewport = window.visualViewport
  if (!viewport) return
  const touch = matchMedia("(any-pointer: coarse)")
  let tallest = 0
  let width = 0
  let open = false
  const read = () => {
    const { scale } = viewport
    const nextWidth = viewport.width * scale
    const height = viewport.height * scale
    if (Math.abs(nextWidth - width) > 1) [width, tallest] = [nextWidth, 0]
    tallest = Math.max(tallest, height)
    const next = touch.matches && height < tallest * 0.75
    if (next !== open) change(open = next)
  }
  viewport.addEventListener("resize", read, { signal })
  read()
}

/** An SVG icon with one path, hidden from assistive technology. */
export function viteHubPageSvgIcon(viewBox: string, path: string, attributes: Record<string, string>): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  for (const [name, value] of Object.entries({ viewBox, "aria-hidden": "true", ...attributes })) svg.setAttribute(name, value)
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path")
  shape.setAttribute("d", path)
  svg.append(shape)
  return svg
}

export function pageActionIcon(icon: string | { fill: string }): SVGSVGElement {
  return typeof icon === "string"
    ? viteHubPageSvgIcon("0 0 24 24", icon, { fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" })
    : viteHubPageSvgIcon("0 0 24 24", icon.fill, { fill: "currentColor" })
}

function createPillHexagon(): SVGSVGElement {
  const svg = viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, { class: "pill-hexagon" })
  const path = svg.querySelector("path")!
  path.setAttribute("stroke-width", "2")
  path.setAttribute("vector-effect", "non-scaling-stroke")
  return svg
}

type PageTone = "light" | "dark" | "mixed"

let probe: CanvasRenderingContext2D | null | undefined
function colorOf(css: string): [number, number, number, number] {
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  if (!probe) return [0, 0, 0, 0]
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = css
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
  return [r!, g!, b!, a! / 255]
}

let lastTone: { key: string, tone: PageTone } | undefined
function pageTone(): PageTone {
  const root = getComputedStyle(document.documentElement)
  const layers = [root, ...document.body ? [getComputedStyle(document.body)] : []]
  const key = [root.color, ...layers.flatMap(style => [style.backgroundColor, style.backgroundImage])].join("|")
  if (lastTone?.key === key) return lastTone.tone
  const [textRed, textGreen, textBlue] = colorOf(root.color)
  let under = textRed + textGreen + textBlue > 382 ? [18, 18, 18] : [255, 255, 255]
  let mixed = false
  for (const style of layers) {
    const [r, g, b, a] = colorOf(style.backgroundColor)
    if (a === 1) mixed = false
    else if (style.backgroundImage !== "none") mixed = true
    under = [r * a + under[0]! * (1 - a), g * a + under[1]! * (1 - a), b * a + under[2]! * (1 - a)]
  }
  const [r, g, b] = under.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const tone = mixed ? "mixed" : 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.2 ? "dark" : "light"
  lastTone = { key, tone }
  return tone
}

/**
 * Sets `page-tone` on `host` to `dark`, `mixed`, or nothing, from the page that it sits on: the background color of
 * `<html>` and `<body>` over the canvas, which is dark when the default text color is light, as it is for a
 * `color-scheme` that is dark, from CSS or from a meta tag. A background image over a clear color gives `mixed`, where
 * one mid-gray shows on both light and dark. It reads again when an attribute of `<html>` or `<body>` changes, when
 * `<head>` changes, when a stylesheet loads, when a background transitions, and when the system scheme changes.
 */
export function watchViteHubPageTone(host: HTMLElement, signal: AbortSignal): void {
  let frame = 0
  const read = () => {
    frame = 0
    const tone = pageTone()
    if (tone === "light") host.removeAttribute("page-tone")
    else host.setAttribute("page-tone", tone)
  }
  const later = () => {
    frame ||= requestAnimationFrame(read)
  }
  read()
  const observer = new MutationObserver(() => {
    watch()
    later()
  })
  const watch = () => {
    observer.observe(document.documentElement, { attributes: true, childList: true })
    if (document.body) observer.observe(document.body, { attributes: true })
    observer.observe(document.head, { attributes: true, childList: true, subtree: true, characterData: true })
  }
  watch()
  const reread = (event: Event) => {
    if (event.target === document.documentElement || event.target === document.body) later()
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", later, { signal })
  document.addEventListener("transitionend", reread, { capture: true, signal })
  document.addEventListener("load", (event) => {
    if (event.target instanceof HTMLLinkElement) later()
  }, { capture: true, signal })
  signal.addEventListener("abort", () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  }, { once: true })
}

const edges: readonly ViteHubPageToolsEdge[] = ["top", "right", "bottom", "left"]

function isEdge(value: unknown): value is ViteHubPageToolsEdge {
  return edges.some(edge => edge === value)
}

/** A dock from untrusted input, such as `localStorage` or a script tag, or `undefined` when it is not one. */
export function readViteHubPageDock(value: unknown): ViteHubPageToolsDock | undefined {
  const edge: unknown = value !== null && typeof value === "object" ? Reflect.get(value, "edge") : undefined
  const at: unknown = value !== null && typeof value === "object" ? Reflect.get(value, "at") : undefined
  return isEdge(edge) && typeof at === "number" && at >= 0 && at <= 100 ? { edge, at } : undefined
}

/** The dock that `key` keeps in `localStorage`, or `undefined`. */
export function storedViteHubPageDock(key: string): ViteHubPageToolsDock | undefined {
  try { return readViteHubPageDock(JSON.parse(localStorage.getItem(key) ?? "null")) }
  catch { return undefined }
}

/**
 * The edge that a point is closest to, like the DevTools frame: the screen splits into four parts from its center to
 * points 70px inside its corners, so the top and bottom parts are a little wider.
 */
export function viteHubPageToolsEdgeAt(x: number, y: number, width: number, height: number): ViteHubPageToolsEdge {
  const zone = Math.min(70, height / 4)
  const angle = Math.atan2(y - height / 2, x - width / 2)
  const topLeft = Math.atan2(zone - height / 2, -width / 2)
  const topRight = Math.atan2(zone - height / 2, width / 2)
  const bottomRight = Math.atan2(height / 2 - zone, width / 2)
  const bottomLeft = Math.atan2(height / 2 - zone, -width / 2)
  if (angle >= topLeft && angle <= topRight) return "top"
  if (angle > topRight && angle < bottomRight) return "right"
  if (angle >= bottomRight && angle <= bottomLeft) return "bottom"
  return "left"
}

function placeAlong(center: number, size: number, start: number, end: number, length: number): number {
  const free = length - start - end - size
  const at = free > 0 ? Math.min(100, Math.max(0, (center - start - size / 2) / free * 100)) : 50
  return at < 2 ? 0 : at > 98 ? 100 : Math.abs(at - 50) < 3 ? 50 : Math.round(at * 10) / 10
}

/**
 * The pill's anchor for tool windows, which stays at the bottom corner during a temporary side placement. There it
 * gives `beside` instead of `thickness`.
 */
export interface ViteHubPagePillPlace extends ViteHubPageToolsDock {
  collapsed: boolean
}

/** The safe-area insets of the screen, in pixels. */
export interface ViteHubPageSafeArea {
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * Where a tool window goes next to the open pill that stands upright in the bottom corner, and the most room that the
 * window styles of `page-tools-window.ts` give it there: inside the safe area, 16px from the sides, 8px above the bar,
 * and below the whole-page comments island, or below the safe top on the phone sheet up to 640px wide. It stands `beside`
 * the pill when it is 300px wide there, else `above` it when it is 240px high there, else the pill folds to its mark
 * (`fold`) while the window is shown. Beside the pill and folded, the window stands on the default bar, 54px high when
 * `coarse` and 38px otherwise, so it keeps all the height above the bar; above the pill it keeps the full width.
 * `pageBar` is `--vitehub-page-bar` in pixels: the window also stays 8px above the page's own bottom bar.
 */
export function viteHubPageWindowRoom(viewport: { width: number, height: number }, pill: { width: number, height: number }, coarse: boolean, safe: ViteHubPageSafeArea = { top: 0, right: 0, bottom: 0, left: 0 }, pageBar = 0): { fit: "beside" | "above" | "fold", width: number, height: number } {
  const width = viewport.width - Math.max(16, safe.left) - Math.max(16, safe.right)
  const top = viewport.width > 640 ? Math.max(12, safe.top) + 40 : safe.top
  const height = (bar: number) => viewport.height - top - Math.max(Math.max(16, safe.bottom) + bar, pageBar) - 8
  if (width - pill.width - 8 >= 300) return { fit: "beside", width: width - pill.width - 8, height: height(coarse ? 54 : 38) }
  if (height(pill.height) >= 240) return { fit: "above", width, height: height(pill.height) }
  return { fit: "fold", width, height: height(coarse ? 54 : 38) }
}

export interface ViteHubPagePillOptions {
  /**
   * The name of the pill element. Page styles and queries find it by this name, and it names the pill's View
   * Transition, so a second kind of pill on the same page needs its own name.
   */
  name: string
  /** The accessible name of the toolbar, such as "ViteHub tools". It also names the mark: "Hide <label>". */
  label: string
  /** The icon in the mark, 16px. The mark collapses the pill, and dragging it moves the pill. */
  mark: SVGElement
  /**
   * What the collapsed pill shows. `hexagon`, the default, is the dark glass ViteHub hexagon. `mark` is the mark itself,
   * 1.5 times larger, with no glass around it, for a mark that is a picture of its own, such as Drop's hand.
   */
  fold?: "hexagon" | "mark"
  /** The named slots, in order: each segment is a child of the pill element with one of these `slot` names. */
  slots: readonly string[]
  /** The `localStorage` keys that keep whether the pill is collapsed and where it docks. */
  storage: { collapsed: string, dock: string }
  /** Where the pill docks, and whether it is collapsed, while the browser keeps neither. Default: the bottom middle, open. */
  initial?: { dock?: ViteHubPageToolsDock, collapsed?: boolean }
  /**
   * A temporary request to fold to the mark without changing the browser's saved choices. While it is active, a pill
   * on the bottom edge that the person never moved goes to the nearer bottom corner and opens upright there, clear of a
   * bar centered on the bottom. A pill that the person dropped on the bottom edge stays there and opens flat.
   */
  markOnly?: {
    active: () => boolean
    /** Calls `change` when the request changes, until `signal` aborts. */
    watch: (change: () => void, signal: AbortSignal) => void
    /** Starts open for this request, such as after turning the tools on from an off mark. */
    opened?: boolean
  }
  /** The button at the end that closes the tools. Without it the pill has none. */
  exit?: {
    label: string
    /** `keyboard`: the button was pressed with a key, so the focus should move to what replaces it. */
    press: (keyboard: boolean) => void
    /**
     * Makes the button open a menu instead of pressing: it gets the button and returns the nodes, such as the menu and
     * its style, that go next to it in the pill's shadow root.
     */
    menu?: (button: HTMLButtonElement) => Node[]
  }
  /** Reports the anchor for tool windows when the pill docks or changes size. */
  onPlace?: (place: ViteHubPagePillPlace) => void
  /**
   * The tool windows. While one is shown and `viteHubPageWindowRoom` has no room for it next to the open pill in the
   * bottom corner, the pill folds to its mark. It opens again when the windows hide, and pressing the mark hides them.
   */
  windows?: {
    shown: () => boolean
    hide: () => void
    /** Calls `change` when a window shows or hides, until `signal` aborts. */
    watch: (change: () => void, signal: AbortSignal) => void
  }
  /** The node that holds the pill. Default: the root element, so a router that replaces the body keeps it. */
  parent?: ParentNode
  /** Removes the pill. */
  signal: AbortSignal
}

interface PillFold {
  move(change: () => void, wait?: number): Promise<void>
  readonly moving: boolean
}

const folds = new WeakMap<HTMLElement, PillFold>()
const notices = new WeakMap<HTMLElement, (text: string | undefined) => void>()

/**
 * Sets the notice of a pill: a state of the page that the person must not miss while the pill is collapsed, such as
 * `This page shows a draft`. The collapsed mark then has an orange dot, and its name ends with the text, so the state
 * does not depend on the color. `undefined` removes the notice.
 */
export function noteViteHubPagePill(pill: HTMLElement, text: string | undefined): void {
  notices.get(pill)?.(text)
}

function restScale(element: Element | null): number {
  const transform = element ? getComputedStyle(element).transform : "none"
  const scale = /^matrix\(([^,]+)/.exec(transform)?.[1]
  return scale ? Number.parseFloat(scale) || 1 : 1
}

function createPillFold(pill: HTMLElement, toolbar: HTMLElement, mark: HTMLElement, onStart: () => void, onRest: () => void): PillFold {
  const collapsedPoints = () => pill.getAttribute("fold") === "mark" ? markBoxPoints : hexagonPoints
  const icon = () => mark.querySelector("svg")
  let markPlace = { x: 0, y: 0 }
  let markScale = 1
  let holding = false
  let waiting: ReturnType<typeof setTimeout> | undefined
  let resting: Array<() => void> = []
  const draw = () => {
    pill.toggleAttribute("folding", holding || folded.active)
    if (!holding && !folded.active && !x.active && !y.active) {
      writeMotionStyle(toolbar, { "clip-path": null })
      writeMotionStyle(pill, { translate: null })
      writeMotionStyle(mark, { translate: null })
      const svg = icon()
      if (svg) writeMotionStyle(svg, { scale: null })
      for (const resolve of resting) resolve()
      resting = []
      onRest()
      return
    }
    const collapsed = pill.hasAttribute("collapsed")
    const amount = folded.value
    writeMotionStyle(toolbar, { "clip-path": holding || folded.active ? between(barPoints, collapsedPoints(), amount) : null })
    writeMotionStyle(pill, { translate: `${x.value.toFixed(2)}px ${y.value.toFixed(2)}px` })
    const rest = collapsed ? markPlace : { x: 0, y: 0 }
    writeMotionStyle(mark, { translate: `${(markPlace.x * amount - rest.x).toFixed(2)}px ${(markPlace.y * amount - rest.y).toFixed(2)}px` })
    const svg = icon()
    if (svg) writeMotionStyle(svg, { scale: ((1 + (markScale - 1) * amount) / (collapsed ? markScale : 1)).toFixed(4) })
  }
  const folded = createSpring(0, draw, springs.snappy)
  const x = createSpring(0, draw, springs.snappy)
  const y = createSpring(0, draw, springs.snappy)
  const place = () => {
    const box = toolbar.getBoundingClientRect()
    return { x: box.left + box.width / 2 - x.value, y: box.top + box.height / 2 - y.value }
  }
  const readMark = () => {
    markPlace = { x: Number.parseFloat(mark.style.getPropertyValue("--vitehub-mark-x")) || 0, y: Number.parseFloat(mark.style.getPropertyValue("--vitehub-mark-y")) || 0 }
    if (pill.hasAttribute("collapsed")) markScale = restScale(icon())
  }
  return {
    get moving() {
      return holding || folded.active || x.active || y.active
    },
    move(change, wait = 0) {
      onStart()
      const done = new Promise<void>(resolve => resting.push(resolve))
      const before = place()
      const was = pill.hasAttribute("collapsed")
      readMark()
      change()
      readMark()
      const after = place()
      const collapsed = pill.hasAttribute("collapsed")
      clearTimeout(waiting)
      holding = true
      for (const [spring, distance] of [[x, before.x - after.x + x.value], [y, before.y - after.y + y.value]] as const) {
        const velocity = spring.velocity
        spring.set(distance)
        if (velocity) spring.to(distance, { velocity })
      }
      if (!folded.active) folded.set(was ? 1 : 0)
      const start = () => {
        holding = false
        x.to(0, { preset: springs.snappy })
        y.to(0, { preset: springs.snappy })
        folded.to(collapsed ? 1 : 0, { preset: springs.snappy })
      }
      if (wait > 0 && !prefersReducedMotion()) waiting = setTimeout(start, wait * getMotionSlowFactor())
      else start()
      return done
    },
  }
}

/**
 * Draws a pill docked to an edge of the page, with the mark, a named slot per segment, and the optional exit button.
 * The mark collapses the pill to itself, and dragging the mark docks the pill to another edge. The browser remembers
 * both. Returns the pill element; put each segment in it as a child with its `slot` name.
 */
export function mountViteHubPagePill(options: ViteHubPagePillOptions): HTMLElement {
  const { signal } = options
  const pill = document.createElement(options.name)
  pill.style.viewTransitionName = options.name
  if (options.fold === "mark") pill.setAttribute("fold", "mark")
  const shadow = pill.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  style.textContent = viteHubPagePillStyles
  const toolbar = document.createElement("div")
  toolbar.setAttribute("role", "toolbar")
  toolbar.setAttribute("aria-label", options.label)
  if (options.fold !== "mark") toolbar.append(createPillHexagon())
  const mark = document.createElement("button")
  mark.className = "mark"
  mark.dataset.motionPress = ""
  mark.append(options.mark)
  const initiallyCollapsed = options.initial?.collapsed === true
  const collapse = (collapsed: boolean) => {
    if (collapsed) toolbar.scrollTo(0, 0)
    pill.toggleAttribute("collapsed", collapsed)
    if (collapsed && options.fold !== "mark") mark.dataset.motionPressTarget = "[role=toolbar]"
    else delete mark.dataset.motionPressTarget
    mark.setAttribute("aria-expanded", String(!collapsed))
    name()
  }
  const name = () => {
    const notice = pill.getAttribute("notice")
    const label = `${pill.hasAttribute("collapsed") ? "Show" : "Hide"} ${options.label}${notice ? `. ${notice}` : ""}`
    mark.setAttribute("aria-label", label)
    mark.title = `${label}. Drag to move.`
  }
  notices.set(pill, (text) => {
    if (text) pill.setAttribute("notice", text)
    else pill.removeAttribute("notice")
    name()
  })
  const markOnly = () => options.markOnly?.active() === true
  let opened = options.markOnly?.opened === true
  const folded = () => markOnly() ? !opened : storedCollapsed(options.storage.collapsed) ?? initiallyCollapsed
  collapse(folded())
  const foldTo = (collapsed: boolean) => {
    const from = shown
    const focused = collapsed && pill.contains(document.activeElement)
    foldingFromSide = undefined
    if (collapsed && from.edge !== "bottom" && bottomMarkDock(dock)) foldingFromSide = from
    void fold.move(() => {
      collapse(collapsed)
      place(dock)
    }, collapsed && !pill.hasAttribute("collapsed") ? 40 : 0).then(() => {
      if (!foldingFromSide) return
      foldingFromSide = undefined
      if (pill.hasAttribute("collapsed")) place(dock)
    })
    if (focused) mark.focus({ preventScroll: true })
  }
  mark.addEventListener("click", () => {
    if (dragged()) return
    const collapsed = !pill.hasAttribute("collapsed")
    crowded = false
    foldTo(collapsed)
    if (!collapsed && cramped()) options.windows?.hide()
    if (markOnly()) {
      opened = !collapsed
      return
    }
    try {
      if (collapsed === initiallyCollapsed) localStorage.removeItem(options.storage.collapsed)
      else localStorage.setItem(options.storage.collapsed, collapsed ? "1" : "0")
    }
    catch {
      // Storage may be disabled or full; keep the in-memory toggle state.
    }
  })
  const exit = options.exit
  let button: HTMLButtonElement | undefined
  if (exit) {
    button = document.createElement("button")
    button.className = "exit"
    button.dataset.motionPress = ""
    button.setAttribute("aria-label", exit.label)
    button.title = exit.label
    button.append(viteHubPageSvgIcon("0 0 24 24", "M18 6 6 18M6 6l12 12", { width: "15", height: "15", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }))
    if (!exit.menu) button.addEventListener("click", event => exit.press(event.detail === 0))
  }
  toolbar.append(mark, ...button ? [button] : [])
  const tabs = document.createElement("slot")
  tabs.name = "tab"
  tabs.className = "tabs"
  const pageBar = document.createElement("span")
  pageBar.className = "page-bar"
  const notice = document.createElement("span")
  notice.className = "notice"
  shadow.append(style, tabs, toolbar, pageBar, notice)
  if (button && exit?.menu) shadow.append(...exit.menu(button))
  for (const name of options.slots) {
    const slot = document.createElement("slot")
    slot.name = name
    toolbar.insertBefore(slot, button ?? null)
  }
  const stored = storedViteHubPageDock(options.storage.dock)
  let dock = stored ?? options.initial?.dock ?? { edge: "bottom", at: 50 }
  let chosen = stored !== undefined
  let shown = dock
  let foldingFromSide: ViteHubPageToolsDock | undefined
  const bottomMarkDock = (next: ViteHubPageToolsDock): ViteHubPageToolsDock | undefined =>
    markOnly() && !chosen && !pill.hasAttribute("dragging") && next.edge === "bottom"
      ? { edge: "bottom", at: next.at < 50 ? 0 : 100 }
      : undefined
  const vertical = () => shown.edge === "left" || shown.edge === "right"
  const coarse = matchMedia("(any-pointer: coarse)")
  let upright = { width: 0, height: 0 }
  let crowded = false
  const windowRoom = () => {
    const style = getComputedStyle(pill)
    const inset = (side: keyof ViteHubPageSafeArea) => Number.parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0
    const barTop = Number.parseFloat(getComputedStyle(pageBar).height) || 0
    return viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, upright, coarse.matches, { top: inset("top"), right: inset("right"), bottom: inset("bottom"), left: inset("left") }, barTop)
  }
  const cramped = () => options.windows?.shown() === true && bottomMarkDock(dock) !== undefined && windowRoom().fit === "fold"
  const refit = () => {
    const next = !folded() && cramped()
    if (next === crowded || pill.hasAttribute("dragging")) return
    crowded = next
    foldTo(folded() || crowded)
  }
  const place = (next: ViteHubPageToolsDock) => {
    dock = next
    const collapsed = pill.hasAttribute("collapsed")
    const corner = bottomMarkDock(next)
    shown = corner ? collapsed ? foldingFromSide ?? corner : { edge: corner.at === 0 ? "left" : "right", at: 100 } : next
    pill.setAttribute("edge", shown.edge)
    toolbar.setAttribute("aria-orientation", shown.edge === "left" || shown.edge === "right" ? "vertical" : "horizontal")
    pill.style.setProperty("--at", String(shown.at))
    const hexagon = viteHubPageHexagonSize(pill)
    const thickness = collapsed ? vertical() ? hexagon.width : hexagon.height : vertical() ? toolbar.offsetWidth : toolbar.offsetHeight
    if (corner && !collapsed) upright = { width: toolbar.offsetWidth, height: toolbar.offsetHeight }
    const besidePill = corner && !collapsed && windowRoom().fit === "beside" ? { beside: upright.width + 8 } : { thickness: toolbar.offsetHeight }
    options.onPlace?.(corner ? { ...corner, collapsed: false, ...besidePill } : { ...shown, collapsed, thickness })
    mark.style.setProperty("--vitehub-mark-x", `${toolbar.clientWidth / 2 - mark.offsetLeft - mark.offsetWidth / 2}px`)
    mark.style.setProperty("--vitehub-mark-y", `${toolbar.clientHeight / 2 - mark.offsetTop - mark.offsetHeight / 2}px`)
  }
  const dragged = dragViteHubPageDock({
    host: pill,
    handle: mark,
    dock: () => dock,
    shape: (side) => {
      const collapsed = pill.hasAttribute("collapsed")
      const size = collapsed ? side ? pill.offsetHeight : pill.offsetWidth : side ? toolbar.offsetHeight : toolbar.offsetWidth
      const lead = collapsed ? size / 2 : side ? mark.offsetTop + mark.offsetHeight / 2 : mark.offsetLeft + mark.offsetWidth / 2
      const part = collapsed ? side ? viteHubPageHexagonSize(pill).height : viteHubPageHexagonSize(pill).width : size
      return { size, lead, part, margin: collapsed ? 2 : 16 }
    },
    place,
    drop: () => {
      chosen = true
      void fold.move(() => place(dock)).then(refit)
      try { localStorage.setItem(options.storage.dock, JSON.stringify({ edge: dock.edge, at: dock.at })) }
      catch {
        // Storage may be disabled or full; keep the in-memory dock position.
      }
    },
    signal,
  })

  const parts = createMotionList(toolbar, {
    items: () => [mark, ...[...pill.children].filter((part): part is HTMLElement => part instanceof HTMLElement && part.slot !== "tab"), ...button ? [button] : []],
    movesOnly: true,
  })
  let box = { width: 0, height: 0 }
  let grown = { top: 0, right: 0, bottom: 0, left: 0 }
  const glass = createSpring(0, (value, velocity) => {
    const rest = velocity === 0 && value === 0
    writeMotionStyle(toolbar, { "clip-path": rest ? null : `inset(${[grown.top, grown.right, grown.bottom, grown.left].map(side => `${(side * value).toFixed(2)}px`).join(" ")} round 12px)` })
  }, springs.snappy)
  const fold = createPillFold(pill, toolbar, mark, () => glass.stop(), () => parts.measure())
  folds.set(pill, fold)
  const stopMotion = [installMotion(pill, viteHubPillMotion), installMotion(shadow, viteHubPillMotion)]
  if (signal.aborted) {
    for (const stop of stopMotion) stop()
    return pill
  }
  const resized = new ResizeObserver((entries) => {
    place(dock)
    refit()
    if (!entries.some(entry => entry.target === toolbar)) return
    const before = box
    box = { width: toolbar.offsetWidth, height: toolbar.offsetHeight }
    if (pill.hasAttribute("collapsed") || pill.hasAttribute("dragging") || fold.moving) return
    if (!before.width) return parts.measure()
    parts.play()
    parts.measure()
    const change = { x: box.width - before.width, y: box.height - before.height }
    const corner = {
      x: vertical() ? shown.edge === "right" ? change.x : 0 : change.x * shown.at / 100,
      y: vertical() ? change.y * shown.at / 100 : shown.edge === "bottom" ? change.y : 0,
    }
    grown = { top: Math.max(0, corner.y), right: Math.max(0, change.x - corner.x), bottom: Math.max(0, change.y - corner.y), left: Math.max(0, corner.x) }
    if (grown.top || grown.right || grown.bottom || grown.left) {
      glass.set(1)
      glass.to(0, { preset: springs.snappy })
    }
  })
  signal.addEventListener("abort", () => {
    pill.remove()
    resized.disconnect()
    glass.stop()
    parts.destroy()
    for (const stop of stopMotion) stop()
  }, { once: true })
  const parent = options.parent ?? document.documentElement
  parent.append(pill)
  keepViteHubPageToolAboveTopLayer(pill, signal)
  watchViteHubPageTone(pill, signal)
  place(dock)
  if (!signal.aborted) {
    resized.observe(toolbar)
    resized.observe(pageBar)
    addEventListener("resize", () => {
      place(dock)
      refit()
    }, { signal })
    watchViteHubPageKeyboard(open => pill.toggleAttribute("keyboard", open), signal)
    options.windows?.watch(refit, signal)
    options.markOnly?.watch(() => {
      opened = false
      crowded = false
      foldTo(folded())
    }, signal)
  }
  return pill
}

/**
 * Folds a pill to its collapsed shape before it goes away, such as when its exit button turns the tools off, so the bar
 * closes into the hexagon instead of vanishing. The bar keeps its size, so its segments may go at once. The browser's
 * saved choice stays as it was, and the pill takes no more input. Resolves when the shape has closed, at once for a
 * collapsed pill, with reduced motion, or for a pill with no layout.
 */
export async function closeViteHubPagePill(pill: HTMLElement): Promise<void> {
  pill.inert = true
  if (pill.hasAttribute("collapsed") || matchMedia("(prefers-reduced-motion: reduce)").matches) return
  const bar = pill.shadowRoot?.querySelector("div")
  const fold = folds.get(pill)
  if (!bar?.offsetWidth || !fold) {
    pill.setAttribute("collapsed", "")
    return
  }
  Object.assign(bar.style, { width: `${bar.offsetWidth}px`, height: `${bar.offsetHeight}px` })
  const closed = fold.move(() => pill.setAttribute("collapsed", ""), 40)
  await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 600 * getMotionSlowFactor()))])
}

/** The part of a pill that a drag moves, along the edge it docks to: a `side` edge is the left or right one. */
export interface ViteHubPageDragShape {
  /** The length of the host element. */
  size: number
  /** How far the point under the pointer is from the start of the host. */
  lead: number
  /** The length of the part that must stay inside the margins, such as the hexagon. */
  part: number
  /** The space it keeps from both ends of the edge, without the safe area. */
  margin: number
}

export interface ViteHubPageDragOptions {
  /** The fixed element with the `edge` attribute and the `--safe-*` properties. It gets `dragging` during a drag. */
  host: HTMLElement
  /** The part that the pointer grabs. */
  handle: HTMLElement
  dock: () => ViteHubPageToolsDock
  shape: (side: boolean) => ViteHubPageDragShape
  /** Moves the host to a dock while the pointer moves. */
  place: (dock: ViteHubPageToolsDock) => void
  /** Runs once when the drag ends, after `dragging` goes away: keep the dock here. */
  drop: () => void
  signal?: AbortSignal
}

/**
 * Lets a pointer drag `handle` to dock `host` to the edge under it, and keeps the point that it grabbed under the
 * pointer. A press that moves less than 4px is a click. Returns whether the press that ends with the current click was
 * a drag, so the click handler can ignore it.
 */
export function dragViteHubPageDock(options: ViteHubPageDragOptions): () => boolean {
  const { host, handle } = options
  let pointerId: number | undefined
  let dragged = false
  handle.style.touchAction = "none"
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointerId !== undefined) return
    pointerId = event.pointerId
    dragged = false
    const box = handle.getBoundingClientRect()
    const grip = { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 }
    handle.setPointerCapture(event.pointerId)
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== event.pointerId) return
      if (!dragged && Math.hypot(moved.clientX - event.clientX, moved.clientY - event.clientY) < 4) return
      dragged = true
      host.setAttribute("dragging", "")
      const width = document.documentElement.clientWidth
      const height = document.documentElement.clientHeight
      const x = moved.clientX - grip.x
      const y = moved.clientY - grip.y
      const edge = viteHubPageToolsEdgeAt(x, y, width, height)
      if (edge !== host.getAttribute("edge")) options.place({ edge, at: options.dock().at })
      const side = edge === "left" || edge === "right"
      const { size, lead, part, margin } = options.shape(side)
      const center = (side ? y : x) - lead + size / 2
      const computed = getComputedStyle(host)
      const start = Math.max(margin, Number.parseFloat(computed.getPropertyValue(side ? "--safe-top" : "--safe-left")) || 0)
      const end = Math.max(margin, Number.parseFloat(computed.getPropertyValue(side ? "--safe-bottom" : "--safe-right")) || 0)
      options.place({ edge, at: placeAlong(center, part, start, end, side ? height : width) })
    }
    handle.addEventListener("pointermove", move)
    const finish = (lost: PointerEvent) => {
      if (lost.pointerId !== event.pointerId) return
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("lostpointercapture", finish)
      pointerId = undefined
      if (!dragged) return
      host.removeAttribute("dragging")
      options.drop()
      setTimeout(() => { dragged = false })
    }
    handle.addEventListener("lostpointercapture", finish)
  }, { signal: options.signal })
  return () => dragged
}

/** The collapsed hexagon's size, from the CSS of a pill or of its off mark. */
export function viteHubPageHexagonSize(pill: HTMLElement): { width: number, height: number } {
  const height = Number.parseFloat(getComputedStyle(pill).getPropertyValue("--vitehub-hex-h")) || 20
  return { width: height * 10 / 9, height }
}

function storedCollapsed(key: string): boolean | undefined {
  try {
    const value = localStorage.getItem(key)
    return value === "1" ? true : value === "0" ? false : undefined
  }
  catch { return undefined }
}
