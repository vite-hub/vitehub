import { appearEffect, createSpring, installMotion, pressEffect, springs, writeMotionStyle } from "@vite-hub/ui/motion/core"

import { invariant } from "../invariant.ts"
import { viteHubPageExitMenu } from "./page-account.ts"
import { mountViteHubPageActions } from "./page-actions.ts"
import { closeViteHubPagePill, dragViteHubPageDock, mountViteHubPagePill, noteViteHubPagePill, storedViteHubPageDock, viteHubPageHexagonSize, viteHubPageMarkPath, viteHubPagePillStyles, viteHubPageSvgIcon, viteHubPillMotion, watchViteHubPageTone } from "./page-pill.ts"
import { readViteHubPageSession, viteHubPageToolsQuery, viteHubPillAttribute, viteHubPillButtonStyles } from "./page-tools-shared.ts"
import { createViteHubPageWindow, dockViteHubPageWindows, hideViteHubPageWindows, viteHubPageWindowShown, watchViteHubPageWindows } from "./page-tools-window.ts"
import { keepViteHubPageToolAboveTopLayer } from "./page-top-layer.ts"

import type { ViteHubPageAction } from "./page-actions.ts"
import type { LoadViteHubPageToolsOptions, PageToolsPill, ViteHubPageToolModule } from "./page-tools-loader.ts"
import type { ViteHubPageSession, ViteHubPageToolInfo } from "./page-tools-shared.ts"
import type { ViteHubPageToolsDock, ViteHubPageWindow } from "./page-tools-window.ts"

function startOf(module: unknown): ViteHubPageToolModule["default"] | undefined {
  const start: unknown = module !== null && typeof module === "object" ? Reflect.get(module, "default") : undefined
  // SAFETY: a page tool script exports its start function as default. The loader checks that it is a function.
  return start instanceof Function ? start as ViteHubPageToolModule["default"] : undefined
}

const offMarkStyles = `:host([off]){--vitehub-hex-h:14px;filter:drop-shadow(0 1px 2px rgb(0 0 0/25%))}
:host([off]) button{position:relative;display:block;width:var(--vitehub-hex-w);min-width:0;height:var(--vitehub-hex-h);padding:0;border-radius:4px;pointer-events:auto;cursor:grab;opacity:.55;transition:opacity 150ms ease-out}
:host([off][page-tone=mixed]) button{opacity:1}
:host([off][edge=bottom]) button{transform-origin:calc(var(--at) * 1%) 100%}
:host([off][edge=top]) button{transform-origin:calc(var(--at) * 1%) 0}
:host([off][edge=left]) button{transform-origin:0 calc(var(--at) * 1%)}
:host([off][edge=right]) button{transform-origin:100% calc(var(--at) * 1%)}
:host([off][closing]) button{opacity:1}
:host([off][dragging]) button{opacity:1;cursor:grabbing}
:host([off]) button::before{content:"";position:absolute;inset:-6px}
svg{display:block;width:100%;height:100%;overflow:visible;fill:rgb(17 17 17/92%);stroke:oklch(0.95 0 0);stroke-width:1px;vector-effect:non-scaling-stroke;transition:fill 150ms ease-out}
:host([off]) button:focus-visible{opacity:1}
:host([off][dragging]) svg{scale:none}
@media(hover:hover){:host([off]) button:hover{opacity:1;background:none}button:hover svg{fill:rgb(38 38 38/94%)}}
:host([page-tone]) svg{fill:var(--vitehub-pill-mark);stroke:var(--vitehub-pill-mark-line)}
@media(hover:hover){:host([page-tone]) button:hover svg{fill:var(--vitehub-pill-mark-hover)}}
@media(any-pointer:coarse){:host([off]){--vitehub-hex-h:20px}:host([off]) button{min-width:0;height:var(--vitehub-hex-h)}:host([off]) button::before{inset:-10px}}
@media(prefers-reduced-motion:reduce){:host([off]) button,svg{transition:none}}`

const offKey = "vitehub-tools-off"
const collapsedKey = "vitehub-tools-collapsed"
const dockKey = "vitehub-tools-dock"

const defaultPill: PageToolsPill = {
  name: "vitehub-pill",
  label: "ViteHub tools",
  off: offKey,
  collapsed: collapsedKey,
  dock: dockKey,
}

const accountSlot = "vitehub-account"
const actionsSlot = "vitehub-actions"

function storedOff(key: string): boolean {
  try { return localStorage.getItem(key) === "1" }
  catch { return false }
}

function rememberOff(key: string, off: boolean): void {
  try {
    if (off) localStorage.setItem(key, "1")
    else localStorage.removeItem(key)
  }
  catch {
    // Storage access can fail in private browsing or restricted iframes.
  }
}

let crowded = false
let docked = false

function pageAsksForMark(): boolean {
  return document.documentElement.getAttribute(viteHubPillAttribute) === "mark" || crowded
}

function storedDockText(): string | null {
  try { return localStorage.getItem(dockKey) }
  catch { return null }
}

function pageControlAtPillPlace(): boolean {
  if (docked || typeof document.elementsFromPoint !== "function") return false
  const small = (element: Element) => {
    const box = element.getBoundingClientRect()
    return box.width * box.height < innerWidth * innerHeight / 2
  }
  const points = Array.from({ length: 18 }, (_, index) => [
    Math.min(innerWidth - 1, Math.max(0, innerWidth / 2 - 128 + (index % 9) * 32)),
    innerHeight - (index < 9 ? 24 : 44),
  ] as const)
  const walked = new Set<Element>()
  const fixedAncestor = new Map<Element, Element | null>()
  for (const [x, y] of points) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (walked.has(element)) continue
      walked.add(element)
      const chain: Element[] = []
      let found: Element | null = null
      for (let node: Element | null = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        if (node.localName.startsWith("vitehub-")) break
        if (fixedAncestor.has(node)) {
          found = fixedAncestor.get(node) ?? null
          break
        }
        chain.push(node)
        const style = getComputedStyle(node)
        if (style.position === "fixed" || (style.position === "sticky" && style.bottom !== "auto")) {
          found = node
          break
        }
        if (/auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) break
      }
      for (const ancestor of chain) fixedAncestor.set(ancestor, found)
      if (found && (small(found) || (found !== element && small(element)))) return true
    }
  }
  return false
}

function asideOf(dock: ViteHubPageToolsDock): ViteHubPageToolsDock {
  return dock.edge === "bottom" ? { edge: "bottom", at: dock.at < 50 ? 0 : 100 } : dock
}

function watchPageAsk(change: () => void, signal: AbortSignal): void {
  let asked = pageAsksForMark()
  let seen = storedDockText()
  const crowdedController = new AbortController()
  const stopCrowdedWatchers = () => crowdedController.abort()
  signal.addEventListener("abort", stopCrowdedWatchers, { once: true })
  const check = () => {
    docked ||= storedDockText() !== seen
    const was = crowded
    crowded = document.visibilityState === "hidden" ? crowded : pageControlAtPillPlace()
    if (was && !crowded && docked && document.querySelector("vitehub-pill")?.hasAttribute("collapsed")) {
      try { localStorage.setItem(collapsedKey, "1") }
      catch {
        // Storage access can fail in private browsing or restricted iframes.
      }
    }
    if (docked) stopCrowdedWatchers()
    if (pageAsksForMark() === asked) return
    asked = !asked
    change()
  }
  const observer = new MutationObserver(check)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [viteHubPillAttribute] })
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = () => {
    if (docked) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      check()
    }, 200)
  }
  let added: MutationObserver | undefined
  if (!docked) {
    added = new MutationObserver((records) => {
      if (records.some(record => !(record.target instanceof Element && record.target.localName.startsWith("vitehub-")))) later()
    })
    added.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "style"] })
    addEventListener("scroll", later, { capture: true, passive: true, signal: crowdedController.signal })
    addEventListener("resize", later, { signal: crowdedController.signal })
    document.addEventListener("pointerup", later, { signal: crowdedController.signal })
    crowdedController.signal.addEventListener("abort", () => {
      added?.disconnect()
      clearTimeout(timer)
      timer = undefined
    }, { once: true })
  }
  addEventListener("storage", (event) => {
    if (event.key === null || event.key === dockKey) seen = storedDockText()
    later()
  }, { signal })
  signal.addEventListener("abort", () => {
    observer.disconnect()
    added?.disconnect()
    clearTimeout(timer)
  }, { once: true })
}

function mountOffMark(pill: PageToolsPill, isDefaultPill: boolean, stopped: AbortSignal, turnOn: () => void, focus: boolean, from?: number): void {
  if (stopped.aborted) return
  const mark = document.createElement(pill.off)
  mark.setAttribute("off", "")
  mark.setAttribute("collapsed", "")
  if (from) mark.setAttribute("closing", "")
  mark.style.viewTransitionName = pill.name
  const stored = storedViteHubPageDock(pill.dock)
  let dock = stored ?? pill.initialDock ?? { edge: "bottom", at: 50 }
  let chosen = stored !== undefined
  const place = () => {
    const shown = isDefaultPill && pageAsksForMark() && !chosen && !mark.hasAttribute("dragging") ? asideOf(dock) : dock
    mark.setAttribute("edge", shown.edge)
    mark.style.setProperty("--at", String(shown.at))
  }
  place()
  const watching = new AbortController()
  stopped.addEventListener("abort", () => {
    watching.abort()
    mark.remove()
  }, { once: true, signal: watching.signal })
  if (isDefaultPill) watchPageAsk(place, watching.signal)
  const shadow = mark.attachShadow({ mode: "open" })
  const stopMotion = installMotion(shadow, viteHubPillMotion)
  watching.signal.addEventListener("abort", stopMotion, { once: true })
  const style = document.createElement("style")
  style.textContent = `${viteHubPagePillStyles}\n${offMarkStyles}`
  const button = document.createElement("button")
  button.type = "button"
  button.title = `Turn on ${pill.label}`
  button.dataset.motionPress = ""
  button.setAttribute("aria-label", button.title)
  button.append(viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, {}))
  shadow.append(style, button)
  document.documentElement.append(mark)
  keepViteHubPageToolAboveTopLayer(mark, watching.signal)
  watchViteHubPageTone(mark, watching.signal)
  if (from) {
    const start = from / viteHubPageHexagonSize(mark).height
    const shrink = createSpring(start, (value, velocity) => {
      const rest = velocity === 0 && value === 1
      writeMotionStyle(button, { scale: rest ? null : value.toFixed(4) })
      if (rest) mark.removeAttribute("closing")
    }, springs.snappy)
    shrink.set(start)
    shrink.to(1, { preset: springs.snappy })
  }
  const dragged = dragViteHubPageDock({
    host: mark,
    handle: button,
    dock: () => dock,
    shape: (side) => {
      const size = side ? mark.offsetHeight : mark.offsetWidth
      const hexagon = viteHubPageHexagonSize(mark)
      return { size, lead: size / 2, part: side ? hexagon.height : hexagon.width, margin: 2 }
    },
    place: (next) => { dock = next; place() },
    drop: () => {
      chosen = true
      place()
      try { localStorage.setItem(pill.dock, JSON.stringify(dock)) }
      catch {
    // Storage access can fail in private browsing or restricted iframes.
  }
    },
    signal: watching.signal,
  })
  button.addEventListener("click", () => {
    if (dragged()) return
    watching.abort()
    mark.remove()
    turnOn()
  })
  if (focus) button.focus({ preventScroll: true })
}

function rememberStartedScripts(key: string, tools: readonly ViteHubPageToolInfo[]): void {
  try { localStorage.setItem(key, JSON.stringify(tools.filter(tool => !tool.lazy).map(tool => tool.script))) }
  catch {
    // Storage access can fail in private browsing or restricted iframes.
  }
}

export interface MountViteHubPageToolsInput {
  activation: string | null
  givenSession?: ViteHubPageSession
  initialUrl: URL
  options: LoadViteHubPageToolsOptions
  query: URLSearchParams
  rawSession?: unknown
  restart: () => Promise<ViteHubPageToolInfo[]>
  scriptsKey?: string
  sessionRoute: string
  stopped: AbortSignal
  turnedOn: boolean
}

/** Mounts the tools after activation. Keep this export and its input compatible with cached loaders that import runtime-v1.js. */
export async function mountViteHubPageTools(input: MountViteHubPageToolsInput): Promise<ViteHubPageToolInfo[]> {
  const { activation, givenSession, initialUrl, options, query, rawSession, restart, scriptsKey, sessionRoute, stopped, turnedOn } = input
  const controls = options.pill ?? defaultPill
  const isDefaultPill = options.pill === undefined
  const session = givenSession ?? readViteHubPageSession(rawSession)
  if (scriptsKey) rememberStartedScripts(scriptsKey, session.tools)
  if (session.tools.length === 0) return []
  try {
    CSS.registerProperty({ name: "--vitehub-page-bar", syntax: "<length>", inherits: true, initialValue: "0px" })
  }
  catch {
    // Custom property registration throws if already registered or unsupported.
  }
  if (isDefaultPill) {
    docked = storedViteHubPageDock(dockKey) !== undefined
    crowded = pageControlAtPillPlace()
  }
  const load = options.load ?? ((script: string) => import(/* @vite-ignore */ script))
  const linked = activation || session.tools.find(tool => tool.param && query.has(tool.param))?.id
  if (query.has(viteHubPageToolsQuery) || linked || options.open) rememberOff(controls.off, false)
  else if (storedOff(controls.off)) {
    mountOffMark(controls, isDefaultPill, stopped, () => { rememberOff(controls.off, false); void restart() }, false)
    return []
  }

  const open = options.open || linked
  const querySelected = session.tools.some(tool => tool.id === open)
  const pillController = new AbortController()
  const controllers = session.tools.map(() => new AbortController())
  stopped.addEventListener("abort", () => {
    for (const controller of controllers) controller.abort()
    pillController.abort()
  }, { once: true, signal: pillController.signal })
  const exitChecks = new Set<() => boolean>()
  let closing = false
  const canExit = () => !closing && [...exitChecks].every(check => check())
  const exit = (keyboard = false) => {
    if (!canExit()) return
    closing = true
    const opened = session.tools.filter(tool => restored(tool.id))
    for (const tool of session.tools) remember(tool.id, false)
    rememberOff(controls.off, true)
    const url = new URL(location.href)
    if (isDefaultPill || session.tools.some(tool => tool.id === url.searchParams.get(viteHubPageToolsQuery))) url.searchParams.delete(viteHubPageToolsQuery)
    for (const tool of session.tools) if (tool.param) url.searchParams.delete(tool.param)
    if (url.href !== location.href) history.replaceState(history.state, "", url)
    const folded = viteHubPageHexagonSize(pill).height
    const closed = closeViteHubPagePill(pill)
    for (const controller of controllers) controller.abort()
    void closed.then(() => {
      pillController.abort()
      mountOffMark(controls, isDefaultPill, stopped, () => {
        rememberOff(controls.off, false)
        for (const tool of opened) remember(tool.id, true)
        void restart()
      }, keyboard, folded && !matchMedia("(prefers-reduced-motion: reduce)").matches ? folded : undefined)
    })
  }
  const account = session.account
  const pill = mountViteHubPagePill({
    name: controls.name,
    label: controls.label,
    mark: viteHubPageSvgIcon("0 0 20 18", viteHubPageMarkPath, { fill: "currentColor" }),
    slots: [actionsSlot, ...session.tools.map(tool => tool.id), accountSlot],
    storage: { collapsed: controls.collapsed, dock: controls.dock },
    ...(controls.initialDock ? { initial: { dock: controls.initialDock } } : {}),
    exit: {
      label: `Turn off ${controls.label}`,
      press: exit,
      ...(account && !account.guest ? { menu: (button: HTMLButtonElement) => viteHubPageExitMenu({ account, button, turnOff: { label: `Turn off ${controls.label}`, press: exit }, canExit, signal: pillController.signal }) } : {}),
    },
    onPlace: dockViteHubPageWindows,
    windows: { shown: viteHubPageWindowShown, hide: hideViteHubPageWindows, watch: watchViteHubPageWindows },
    ...(isDefaultPill ? { markOnly: { active: pageAsksForMark, watch: watchPageAsk, opened: turnedOn } } : {}),
    signal: pillController.signal,
  })
  pillController.signal.addEventListener("abort", installMotion(pill, { effects: [pressEffect, appearEffect] }), { once: true })
  const toolActions = new Map<string, readonly ViteHubPageAction[]>()
  const actionsBar = document.createElement("vitehub-actions")
  actionsBar.slot = actionsSlot
  const menuBar = document.createElement("vitehub-account")
  menuBar.slot = accountSlot
  pill.append(actionsBar, menuBar)
  const menu = mountViteHubPageActions({
    ...(session.account ? { account: session.account } : {}),
    bar: actionsBar,
    menu: menuBar,
    pill,
    storage: `${controls.name}-layout`,
    actions: () => session.tools.flatMap(tool => (toolActions.get(tool.id) ?? []).map(action => ({ ...action, id: `${tool.id}.${action.id}` }))),
    signal: pillController.signal,
  })
  const notices = new Map<string, string>()
  const note = () => noteViteHubPagePill(pill, [...notices.values()].join(". ") || undefined)
  const windows = new Map<string, ViteHubPageWindow>()
  const windowKey = (id: string) => `vitehub-open:${options.pill?.name ?? sessionRoute}:${id}`
  const remember = (id: string, value: boolean) => {
    try { sessionStorage.setItem(windowKey(id), String(value)) }
    catch {
      // Storage access can fail in private browsing or restricted iframes.
    }
  }
  const restored = (id: string) => { try { return sessionStorage.getItem(windowKey(id)) === "true" } catch { return false } }
  const activators = new Map<string, (path?: string) => Promise<boolean>>()
  const openTool = async (id: string, path?: string) => await activators.get(id)?.(path) ?? false
  const started = await Promise.all(session.tools.map(async (tool, index) => {
    const { signal } = controllers[index]!
    let bar = document.createElement("vitehub-tool")
    bar.slot = tool.id
    pill.append(bar)
    let activate: ((path?: string) => void) | undefined
    let starting: Promise<boolean> | undefined
    let loading: Promise<unknown> | undefined
    const preload = () => {
      if (!loading) {
        loading = load(tool.script)
        loading.catch(() => { loading = undefined })
      }
      return loading
    }
    let mounted = false
    const replaceBar = () => {
      const replacement = document.createElement("vitehub-tool")
      replacement.slot = tool.id
      bar.replaceWith(replacement)
      bar = replacement
    }
    const mountLaunch = () => {
      const shadow = bar.attachShadow({ mode: "open" })
      const stopMotion = installMotion(shadow, viteHubPillMotion)
      signal.addEventListener("abort", stopMotion, { once: true })
      const style = document.createElement("style")
      style.textContent = viteHubPillButtonStyles
      shadow.append(style, launch)
    }
    const run = (path?: string, show = true): Promise<boolean> => {
      if (signal.aborted) return Promise.resolve(false)
      if (mounted) { activate?.(path); return Promise.resolve(true) }
      if (starting) return starting.then(ok => { if (ok) activate?.(path); return ok })
      starting = (async () => {
        const attempt = new AbortController()
        const stop = () => attempt.abort()
        signal.addEventListener("abort", stop, { once: true })
        attempt.signal.addEventListener("abort", () => {
          if (toolActions.delete(tool.id)) menu.update()
          if (notices.delete(tool.id)) note()
        }, { once: true })
        try {
          bar.setAttribute("aria-busy", "true")
          const start = startOf(await preload())
          invariant(start, `the script of a page tool default-exports a function (${tool.script})`)
          if (signal.aborted) return false
          launch.remove()
          if (bar.shadowRoot) replaceBar()
          else bar.replaceChildren()
          const cleanup = start({
            beforeExit: check => {
              const guard = () => check()
              exitChecks.add(guard)
              attempt.signal.addEventListener("abort", () => exitChecks.delete(guard), { once: true })
            }, tool, bar, signal: attempt.signal,
            open: show && (tool.lazy === true || tool.id === open || restored(tool.id)), linked: show && tool.id === linked, exit: () => exit(),
            createWindow: options => {
              const window = createViteHubPageWindow({ ...options, signal: attempt.signal, onHide: () => {
                remember(tool.id, false)
                if (pill.hasAttribute("collapsed")) pill.shadowRoot!.querySelector<HTMLButtonElement>("button.mark")!.focus({ preventScroll: true })
                options.onHide?.()
              } })
              const retained = { ...window, show() {
                if (attempt.signal.aborted) return
                for (const [id, other] of windows) if (id !== tool.id) other.hide()
                remember(tool.id, true)
                window.show()
              }, destroy() {
                if (windows.get(tool.id) === retained) {
                  windows.delete(tool.id)
                  remember(tool.id, false)
                }
                window.destroy()
              } }
              windows.set(tool.id, retained)
              return retained
            }, openTool,
            actions: (actions) => {
              if (attempt.signal.aborted) return
              toolActions.set(tool.id, actions)
              menu.update()
            },
            menu: (items) => {
              if (attempt.signal.aborted) return
              toolActions.set(tool.id, items.map(({ checked, ...item }) => ({ ...item, ...(checked === undefined ? {} : { pressed: checked }) })))
              menu.update()
            },
            notice: (text) => {
              if (attempt.signal.aborted) return
              if (text) notices.set(tool.id, text)
              else notices.delete(tool.id)
              note()
            },
            createTab: () => {
              const tab = document.createElement("vitehub-tab")
              tab.slot = "tab"
              tab.setAttribute("data-motion-appear", "vitehub-pill")
              pill.append(tab)
              attempt.signal.addEventListener("abort", () => tab.remove(), { once: true })
              return tab
            },
            onOpen: handler => { activate = handler },
          })
          mounted = true
          if (path) activate?.(path)
          if (!bar.shadowRoot && !bar.hasChildNodes()) bar.hidden = true
          if (cleanup instanceof Function) {
            if (signal.aborted) cleanup()
            else attempt.signal.addEventListener("abort", () => cleanup(), { once: true })
          }
          return !signal.aborted
        }
        catch (error) {
          attempt.abort()
          signal.removeEventListener("abort", stop)
          if (windows.delete(tool.id)) remember(tool.id, false)
          activate = undefined
          mounted = false
          console.error(`[vitehub] The page tool "${tool.id}" did not start.`, error)
          replaceBar()
          launch.textContent = `Retry ${tool.label}`
          launch.title = "The tool could not load. Try again."
          bar.hidden = false
          mountLaunch()
          return false
        }
        finally { bar.removeAttribute("aria-busy"); starting = undefined }
      })()
      return starting
    }
    const launch = document.createElement("button")
    launch.type = "button"
    launch.textContent = tool.label
    launch.dataset.motionPress = ""
    launch.addEventListener("click", () => void run())
    for (const intent of ["pointerenter", "pointerdown", "focus"]) launch.addEventListener(intent, () => void preload())
    activators.set(tool.id, run)
    if (tool.lazy && tool.id !== open && !restored(tool.id)) { mountLaunch(); return tool }
    await run(undefined, !querySelected || tool.id === open)
    return signal.aborted ? undefined : tool
  }))
  const tools = started.filter((tool): tool is ViteHubPageToolInfo => Boolean(tool))
  if (tools.length === 0) pillController.abort()
  else if (activation !== null) {
    const url = new URL(location.href)
    if (url.pathname === initialUrl.pathname && url.searchParams.get(viteHubPageToolsQuery) === activation
      && (isDefaultPill || session.tools.some(tool => tool.id === activation))) {
      url.searchParams.delete(viteHubPageToolsQuery)
      history.replaceState(history.state, "", url)
    }
  }
  return tools
}
