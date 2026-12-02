const keptTools = new Map<HTMLElement, Element>()
let watcher: ReturnType<typeof watchTopLayer> | undefined

/** Keeps a pill or off mark above native modal dialogs and fullscreen until `signal` aborts. */
export function keepViteHubPageToolAboveTopLayer(host: HTMLElement, signal: AbortSignal): void {
  const home = host.parentElement
  if (!home || signal.aborted) return
  keptTools.set(host, home)
  signal.addEventListener("abort", () => {
    keptTools.delete(host)
    leaveTopLayer(host)
    if (!keptTools.size) {
      watcher?.stop()
      watcher = undefined
    }
  }, { once: true })
  watcher ??= watchTopLayer()
  watcher.refresh()
}

function watchTopLayer() {
  const lifetime = new AbortController()
  const roots = new Set<Document | ShadowRoot>([document])
  const dialogs = new Set<HTMLDialogElement>()
  const probe = document.createElement("div")
  probe.popover = "manual"
  probe.style.cssText = "all:initial!important;display:block!important;position:fixed!important;inset:0 auto auto 0!important;width:2px!important;height:2px!important;opacity:0!important"

  const follow = (raise = false) => {
    const top = activeModal(dialogs, probe) ?? fullscreenTarget()
    for (const [host, home] of keptTools) {
      if (!host.parentElement) continue
      const target = top ?? home
      if (!target.isConnected) continue
      if (host.parentElement !== target) {
        leaveTopLayer(host)
        target.append(host)
      }
      if (!top) leaveTopLayer(host)
      else if (typeof host.showPopover === "function" && (raise || !host.matches(":popover-open"))) {
        leaveTopLayer(host)
        host.popover = "manual"
        host.showPopover()
      }
    }
  }

  const observer = new MutationObserver((records) => {
    let changed = false
    let raise = false
    for (const record of records) {
      if (record.target instanceof HTMLDialogElement && record.type === "attributes") {
        changed = true
        if (record.target.matches(":modal")) raise = true
      }
      for (const node of record.addedNodes) {
        if (node instanceof Element && node.isConnected && node !== probe && !(node instanceof HTMLElement && keptTools.has(node))) {
          if (scan(node)) changed = true
        }
      }
    }
    for (const dialog of dialogs) {
      if (dialog.isConnected) continue
      dialogs.delete(dialog)
      changed = true
    }
    let detachedRoot = false
    for (const root of roots) {
      if (root instanceof ShadowRoot && !root.host.isConnected) {
        roots.delete(root)
        detachedRoot = true
      }
    }
    if (detachedRoot) {
      observer.disconnect()
      for (const root of roots) observe(root)
    }
    if (changed || [...keptTools.keys()].some(host => !host.isConnected && host.parentElement)) follow(raise)
  })

  function observe(root: Document | ShadowRoot) {
    observer.observe(root, { attributes: true, attributeFilter: ["open"], childList: true, subtree: true })
  }

  function scan(node: Element | ShadowRoot): boolean {
    let foundDialog = false
    const visit = (element: Element) => {
      if (element instanceof HTMLDialogElement && !dialogs.has(element)) {
        dialogs.add(element)
        foundDialog = true
      }
      if (element.shadowRoot && addRoot(element.shadowRoot)) foundDialog = true
    }
    if (node instanceof Element) visit(node)
    for (const element of node.querySelectorAll("*")) visit(element)
    return foundDialog
  }

  function addRoot(root: ShadowRoot) {
    if (roots.has(root)) return false
    roots.add(root)
    observe(root)
    return scan(root)
  }

  observe(document)
  document.addEventListener("focusin", (event) => {
    let foundDialog = false
    for (const node of event.composedPath()) {
      if (node instanceof ShadowRoot && node.mode === "open" && addRoot(node)) foundDialog = true
    }
    if (foundDialog) queueMicrotask(() => { if (!lifetime.signal.aborted) follow() })
  }, { signal: lifetime.signal })
  document.addEventListener("fullscreenchange", () => follow(true), { signal: lifetime.signal })
  return {
    refresh() { scan(document.documentElement); follow() },
    stop() { observer.disconnect(); lifetime.abort() },
  }
}

function activeModal(dialogs: Set<HTMLDialogElement>, probe: HTMLElement): HTMLDialogElement | undefined {
  const modals = [...dialogs].filter(dialog => dialog.isConnected && dialog.matches(":modal"))
  if (modals.length < 2 || typeof probe.showPopover !== "function") return modals[0]
  return modals.find(dialog => {
    const root = dialog.getRootNode()
    dialog.append(probe)
    probe.showPopover()
    const hit = (root instanceof ShadowRoot ? root : document).elementFromPoint(1, 1)
    probe.hidePopover()
    probe.remove()
    return hit === probe
  })
}

function fullscreenTarget(): Element | null {
  let target = document.fullscreenElement
  while (target?.shadowRoot?.fullscreenElement && target.shadowRoot.fullscreenElement !== target) {
    target = target.shadowRoot.fullscreenElement
  }
  return target
}

function leaveTopLayer(host: HTMLElement) {
  if (!host.hasAttribute("popover")) return
  if (host.matches(":popover-open")) host.hidePopover()
  host.removeAttribute("popover")
}
