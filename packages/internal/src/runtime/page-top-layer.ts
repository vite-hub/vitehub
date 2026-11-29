interface KeptTool {
  home: Element
  atomic: boolean
}

type MovableParent = Element & { moveBefore?: (node: Node, child: Node | null) => void }

const keptTools = new Map<HTMLElement, KeptTool>()
let topLayers: Element[] = []
let watchingTopLayer: (() => void) | undefined

function canMoveAtomically(): boolean {
  return typeof Element !== "undefined" && "moveBefore" in Element.prototype
}

/**
 * Keeps `host` above the page's modal dialogs and fullscreen element until `signal` aborts. Call it after `host` is in
 * its place: that parent is where it comes back to. The host's styles must not depend on its parent. With `atomic`, the
 * host moves only in a browser that keeps its state through a move, such as a host with an iframe. In other browsers it
 * stays where it is.
 */
export function keepViteHubPageToolAboveTopLayer(host: HTMLElement, options: { signal: AbortSignal, atomic?: boolean }): void {
  const home = host.parentElement
  if (!home || options.signal.aborted) return
  const atomic = options.atomic === true
  if (atomic && !canMoveAtomically()) return
  keptTools.set(host, { home, atomic })
  options.signal.addEventListener("abort", () => {
    keptTools.delete(host)
    leaveTopLayer(host)
    if (!keptTools.size) stopWatchingTopLayer()
  }, { once: true })
  if (!watchingTopLayer) watchTopLayer()
  scanTopLayer()
  followTopLayer()
}

function scanTopLayer() {
  for (const dialog of document.querySelectorAll("dialog")) addTopLayer(dialog)
  addTopLayer(document.fullscreenElement)
}

function watchTopLayer() {
  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof HTMLDialogElement) addTopLayer(record.target)
    }
    followTopLayer()
  })
  mutations.observe(document.documentElement, { attributes: true, attributeFilter: ["open"], childList: true, subtree: true })
  const fullscreen = () => {
    addTopLayer(document.fullscreenElement)
    followTopLayer()
  }
  document.addEventListener("fullscreenchange", fullscreen)
  watchingTopLayer = () => {
    mutations.disconnect()
    document.removeEventListener("fullscreenchange", fullscreen)
  }
}

function stopWatchingTopLayer() {
  watchingTopLayer?.()
  watchingTopLayer = undefined
  topLayers = []
}

function addTopLayer(element: Element | null) {
  if (element && !topLayers.includes(element) && isTopLayer(element)) topLayers.push(element)
}

function isTopLayer(element: Element): boolean {
  if (!element.isConnected) return false
  if (element instanceof HTMLDialogElement) return element.matches(":modal")
  return element === document.fullscreenElement && !(element instanceof HTMLMediaElement || element instanceof HTMLIFrameElement || element instanceof HTMLCanvasElement || element instanceof HTMLImageElement || element instanceof HTMLEmbedElement || element instanceof HTMLObjectElement)
}

function followTopLayer() {
  topLayers = topLayers.filter(isTopLayer)
  const top = topLayers.at(-1)
  const moved: HTMLElement[] = []
  for (const [host, { home, atomic }] of keptTools) {
    const parent = host.parentElement
    if (!host.isConnected) {
      if (parent && parent !== home && !parent.isConnected && home.isConnected) {
        leaveTopLayer(host)
        home.append(host)
      }
      continue
    }
    const target = top ?? home
    if (parent === target || !target.isConnected) continue
    leaveTopLayer(host)
    const into: MovableParent = target
    if (into.moveBefore) into.moveBefore(host, null)
    else if (!atomic) into.append(host)
    else continue
    if (top) moved.push(host)
  }
  moved.sort((a, b) => zIndex(a) - zIndex(b))
  for (const host of moved) enterTopLayer(host)
}

function enterTopLayer(host: HTMLElement) {
  if (!("showPopover" in host)) return
  host.popover = "manual"
  host.showPopover()
}

function leaveTopLayer(host: HTMLElement) {
  if (!host.hasAttribute("popover")) return
  if (host.matches(":popover-open")) host.hidePopover()
  host.removeAttribute("popover")
}

function zIndex(host: HTMLElement): number {
  return Number.parseInt(getComputedStyle(host).zIndex) || 0
}
