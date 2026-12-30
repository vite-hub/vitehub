/**
 * The actions of the page tools pill, which the person arranges. Each tool declares its actions, and each action has a
 * place by default: in the bar, or in the "More" menu at the end of the bar. "Customize pill…" in the menu opens one list
 * of every action. A check box puts an action in the bar, and without it the action is in the menu. The list order is
 * the order of the bar and of the menu. "Aa" shows the name of an action next to its icon in the bar, or the icon only.
 * Actions of one `group`, such as Comments and Copy prompt, are one row that moves as one, and each has its own check box.
 *
 * The layout is the person's, for each pill and each browser: localStorage keeps it, so a phone and a computer each keep
 * their own. It keeps only what the person changed, so a new action takes its default place. On a narrow screen the
 * actions show their icon only by default, so the pill fits. When the bar has two actions or fewer, the first named
 * action keeps its name.
 *
 * An action that is on, such as Edit text while the person edits, shows in the bar while it is on, also when the person
 * keeps it in the menu, so the way to turn it off stays in view.
 *
 * This file runs only in the browser. `tsconfig.browser.json` checks it.
 */
import { createSpring, installMotion, springs, writeMotionStyle } from "@vite-hub/ui/motion/core"

import { mountViteHubPageMenu, wireViteHubPageMenu } from "./page-account.ts"
import { pageActionIcon, viteHubPillMotion } from "./page-pill.ts"
import { viteHubPillButtonStyles } from "./page-tools-shared.ts"

import type { Spring } from "@vite-hub/ui/motion/core"
import type { ViteHubPageMenu, ViteHubPageMenuItem } from "./page-account.ts"
import type { ViteHubPageAccount } from "./page-tools-shared.ts"

/** One action of a tool in the pill. */
export interface ViteHubPageAction {
  /** A name that is unique in the pill and does not change, such as `comments`. The person's layout keeps it. */
  id: string
  /** The name of the action, such as `Comments`. */
  label: string
  /** A 24px SVG path drawn with a 2px stroke, or a solid path filled with the text color. */
  icon?: ViteHubPageMenuItem["icon"]
  /** The key that does the same, as the pill shows it, such as `C` or `⇧C`. */
  keys?: string
  /** The name of the group: the actions of one group, such as Comments and Copy prompt, move as one row. */
  group?: string
  /** Whether what the action turns on is on, such as comment mode. The button is pressed and the menu item is checked. */
  pressed?: boolean
  /** A number next to the name, such as the open comments. */
  count?: number
  /** Whether the action cannot run now, such as Previous on the first item. It keeps its place and does nothing. */
  disabled?: boolean
  /** The tooltip. Default: the name and the key. */
  title?: string
  /** Whether the action is in the bar by default. Default: in the menu. */
  bar?: boolean
  /** Whether the bar shows the name next to the icon by default. Default: the icon only. */
  named?: boolean
  /** A control owned by the tool. In the bar the pill places this slot and sets data-icon-only when the label is hidden. */
  slot?: HTMLElement
  press: () => void
}

/** What the person changed in a pill: the order of the rows, and the actions that they moved or named. */
export interface ViteHubPageActionsLayout {
  /** The rows in the person's order: the `id` of an action, or `group:<name>` for a group. */
  order: string[]
  /** For each action that the person moved: `true` in the bar, `false` in the menu. */
  bar: Record<string, boolean>
  /** For each action whose look the person chose: `true` with its name, `false` with its icon only. */
  named: Record<string, boolean>
  /** Changed shortcuts. An empty string turns a shortcut off. */
  shortcuts?: Record<string, string>
}

/** One row of the list: one action, or the actions of a group. */
export interface ViteHubPageActionRow {
  key: string
  label: string
  actions: Array<{ action: ViteHubPageAction, bar: boolean, named: boolean }>
}

export interface ViteHubPageActionsOptions {
  /** The person who is signed in to the app, for the menu. */
  account?: ViteHubPageAccount
  turnOff?: Parameters<typeof mountViteHubPageMenu>[0]["turnOff"]
  /** The segment of the pill for the actions in the bar, a child of the pill with its own slot. */
  bar: HTMLElement
  /** The segment of the pill for the menu, such as `<vitehub-account slot="vitehub-account">`. */
  menu: HTMLElement
  /** The pill. Default: the parent of `bar`. */
  pill?: HTMLElement | null
  /** The localStorage key of the person's layout, one for each pill, such as `vitehub-pill-layout`. */
  storage: string
  /** Editable defaults by action ID, such as { comments: "C" }. Use shortcut(event) to find the action to run. */
  shortcuts?: Readonly<Record<string, string>>
  /** Keys used outside the action list. */
  reservedKeys?: readonly string[]
  /** The actions of the tools, in their default order. The pill asks again on `update()`. */
  actions: () => readonly ViteHubPageAction[]
  /** Items of the menu that are not actions, such as an account's links. They come after the actions. */
  items?: () => ReadonlyArray<readonly ViteHubPageMenuItem[]>
  /** Removes the actions and the menu when it aborts. */
  signal: AbortSignal
}

const emptyLayout = (): ViteHubPageActionsLayout => ({ order: [], bar: {}, named: {} })

const flags = (value: unknown): Record<string, boolean> => Object.fromEntries(Object.entries(Object(value)).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"))

const chosen = (choices: Record<string, boolean>, id: string): boolean | undefined => Object.hasOwn(choices, id) ? choices[id] : undefined

/** Reads a stored layout. Anything that is not a layout gives the empty layout, so the defaults apply. */
export function readViteHubPageActionsLayout(text: string | null): ViteHubPageActionsLayout {
  let value: unknown
  try { value = JSON.parse(text ?? "null") }
  catch { return emptyLayout() }
  if (value === null || typeof value !== "object") return emptyLayout()
  const order: unknown = Reflect.get(value, "order")
  const shortcuts = Object.entries(Object(Reflect.get(value, "shortcuts"))).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && (entry[1] === "" || /^(Shift\+)?[A-Z]$/.test(entry[1])))
  return {
    ...shortcuts.length ? { shortcuts: Object.fromEntries(shortcuts) } : {},
    order: Array.isArray(order) ? order.filter(key => typeof key === "string") : [],
    bar: flags(Reflect.get(value, "bar")),
    named: flags(Reflect.get(value, "named")),
  }
}

const rowKey = (action: ViteHubPageAction) => action.group ? `group:${action.group}` : action.id

/**
 * Puts the actions in rows, in the person's order, and says for each one whether it is in the bar and whether it shows
 * its name. A row that the layout does not know goes after the row before it in the default order.
 */
export function arrangeViteHubPageActions(actions: readonly ViteHubPageAction[], layout: ViteHubPageActionsLayout, narrow = false): ViteHubPageActionRow[] {
  const rows = new Map<string, ViteHubPageActionRow>()
  for (const action of actions) {
    const key = rowKey(action)
    const row = rows.get(key) ?? { key, label: action.group ?? action.label, actions: [] }
    rows.set(key, row)
    const bar = chosen(layout.bar, action.id) ?? action.bar === true
    row.actions.push({ action, bar, named: chosen(layout.named, action.id) ?? action.named === true })
  }
  const defaults = [...rows.values()]
  const arranged = layout.order.flatMap(key => rows.get(key) ?? [])
  for (const [index, row] of defaults.entries()) {
    if (arranged.includes(row)) continue
    const before = defaults.slice(0, index).findLast(other => arranged.includes(other))
    arranged.splice(before ? arranged.indexOf(before) + 1 : 0, 0, row)
  }
  if (narrow) {
    let first = arranged.flatMap(row => row.actions).filter(item => item.bar || item.action.pressed).length <= 2
    for (const { actions: items } of arranged) {
      for (const item of items) {
        if (Object.hasOwn(layout.named, item.action.id)) continue
        item.named &&= first && item.bar
        if (item.named) first = false
      }
    }
  }
  return arranged
}

const customizePath = "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"
const gripPath = "M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01"
const closePath = "M18 6 6 18M6 6l12 12"

const barStyles = `${viteHubPillButtonStyles}
.units,.unit{display:flex;flex-direction:inherit;align-items:inherit}
.units{gap:8px}
.unit{gap:2px}
[data-action-slot]{display:contents}
[data-icon-only] :not([data-comment-trigger][data-chosen]) > [data-slot=label]{display:none}
button.icon,[data-icon-only] button{padding:0 7px}
button:disabled{opacity:.35;cursor:default}
.count{min-width:16px;padding:0 4px;border-radius:4px;background:var(--vitehub-pill-hover);font-size:10px;line-height:17px;text-align:center;font-variant-numeric:tabular-nums}`

const panelStyles = `.customize{position:fixed;inset:auto;box-sizing:border-box;width:min(340px,var(--menu-width));margin:0;padding:0;overflow:hidden;flex-direction:column;border:1px solid var(--vitehub-pill-line);border-radius:var(--vitehub-pill-radius,12px);background:var(--vitehub-pill-surface,#111);color:var(--vitehub-pill-text);line-height:1.3;box-shadow:var(--vitehub-pill-shadow,0 16px 40px rgb(0 0 0/30%));color-scheme:dark;pointer-events:auto}
.customize:popover-open{display:flex}
@media(max-width:639px){.customize{width:min(400px,var(--menu-width))}}
.customize .head{display:flex;align-items:center;gap:8px;padding:6px 6px 2px 12px}
.customize .head b{flex:1;color:var(--vitehub-pill-strong);font-weight:500}
.customize .hint{margin:0;padding:0 12px 8px;color:var(--vitehub-pill-muted)}
.customize ul{margin:0;padding:0;list-style:none}
.customize .rows{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 4px 4px}
.customize .row{position:relative;border-radius:8px;background:var(--vitehub-pill-surface,#111)}
.customize .line{display:flex;align-items:center;gap:4px;min-height:36px;padding-right:4px}
.customize .members .line{padding-left:28px}
.customize label{display:flex;flex:1;align-items:center;gap:8px;min-width:0;min-height:inherit;cursor:pointer}
.customize label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.customize input{flex:none;width:14px;height:14px;margin:0 0 0 4px;accent-color:var(--vitehub-pill-strong);cursor:pointer}
.customize label svg{width:15px;height:15px;flex:none;color:var(--vitehub-pill-muted)}
.customize .grip{min-width:24px;width:24px;padding:0;color:var(--vitehub-pill-muted);cursor:grab;touch-action:none}
.customize .lifted{z-index:1;background:#2a2a2a;box-shadow:0 8px 20px rgb(0 0 0/40%)}
.customize .lifted .grip{cursor:grabbing}
.customize kbd{box-sizing:border-box;display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 4px;border-radius:4px;background:rgb(255 255 255/8%);font:500 11px/1 ui-sans-serif,system-ui,sans-serif;color:var(--vitehub-pill-muted)}
.customize .aa{font-weight:600}
.customize .aa:disabled{opacity:.35;cursor:default}
.customize .foot{display:flex;align-items:center;gap:8px;padding:4px 6px 6px 12px;border-top:1px solid var(--vitehub-pill-line);color:var(--vitehub-pill-muted)}
.customize .foot button{margin-left:auto}
.customize .foot button:disabled{opacity:.4;cursor:default}
.customize .said{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media(any-pointer:coarse){.customize .line{min-height:44px}.customize .grip{min-width:44px;width:44px}.customize .members .line{padding-left:48px}.customize input{width:18px;height:18px}}`

function element<K extends keyof HTMLElementTagNameMap>(tag: K, properties: Partial<HTMLElementTagNameMap[K]> = {}, attributes: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), properties)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  node.append(...children)
  return node
}

function readStored(key: string): ViteHubPageActionsLayout {
  try { return readViteHubPageActionsLayout(localStorage.getItem(key)) }
  catch { return emptyLayout() }
}

function store(key: string, layout: ViteHubPageActionsLayout | undefined): void {
  try {
    if (layout) localStorage.setItem(key, JSON.stringify(layout))
    else localStorage.removeItem(key)
  }
  catch {
    // A browser without storage keeps the layout for this page only.
  }
}

/**
 * Draws the actions of the pill in `bar` in the person's order, the menu in `menu` with the actions that are not in the
 * bar, and the Customize panel that the menu opens. Call `update()` when the actions change.
 */
export function mountViteHubPageActions(options: ViteHubPageActionsOptions): ViteHubPageMenu & { shortcut: (event: KeyboardEvent) => ViteHubPageAction | undefined } {
  const { bar, signal, storage, shortcuts = {} } = options
  const pill = options.pill === undefined ? bar.parentElement : options.pill
  let layout = readStored(storage)
  let saved: ViteHubPageActionsLayout | undefined
  const narrow = matchMedia("(max-width: 480px)")
  let rows: ViteHubPageActionRow[] = []
  const arrange = () => {
    const actions = options.actions().map((action) => {
      if (!Object.hasOwn(shortcuts, action.id)) return action
      const key = layout.shortcuts?.[action.id] ?? shortcuts[action.id]!
      return { ...action, keys: options.reservedKeys?.includes(key) ? "" : key }
    })
    rows = arrangeViteHubPageActions(actions, layout, narrow.matches)
  }

  const barRoot = bar.attachShadow({ mode: "open" })
  signal.addEventListener("abort", installMotion(barRoot, viteHubPillMotion), { once: true })
  const units = element("div", { className: "units" })
  barRoot.append(element("style", { textContent: barStyles }), units)
  const buttons = new Map<string, HTMLButtonElement>()
  const presses = new Map<string, () => void>()
  const drawButton = ({ action, named }: ViteHubPageActionRow["actions"][number]) => {
    if (action.slot) {
      action.slot.setAttribute("data-action-slot", action.id)
      action.slot.toggleAttribute("data-icon-only", !named && Boolean(action.icon))
      return action.slot
    }
    let button = buttons.get(action.id)
    if (!button) {
      const id = action.id
      button = element("button", { type: "button" }, { "data-action": id, "data-motion-press": "" })
      button.addEventListener("click", () => presses.get(id)?.(), { signal })
      buttons.set(id, button)
    }
    const withName = named || !action.icon
    const count = action.count && !action.pressed ? action.count : 0
    button.replaceChildren(...action.icon ? [pageActionIcon(action.icon)] : [], ...withName ? [action.label] : [], ...count ? [element("span", { className: "count", textContent: String(count) })] : [])
    button.classList.toggle("icon", !withName)
    const title = action.title ?? action.label
    button.title = action.keys && (!action.title || Object.hasOwn(shortcuts, action.id)) ? `${title} (${action.keys})` : title
    if (action.keys) button.setAttribute("aria-keyshortcuts", action.keys)
    else button.removeAttribute("aria-keyshortcuts")
    if (withName && !count) button.removeAttribute("aria-label")
    else button.setAttribute("aria-label", count ? `${action.label}, ${count}` : action.label)
    if (action.pressed === undefined) button.removeAttribute("aria-pressed")
    else button.setAttribute("aria-pressed", String(action.pressed))
    button.disabled = action.disabled === true
    presses.set(action.id, action.press)
    return button
  }
  const drawBar = () => {
    const focused = units.querySelector<HTMLElement>(":focus")
    const shown = new Set<string>()
    units.replaceChildren(...rows.flatMap((row) => {
      const items = row.actions.filter(item => item.bar || item.action.pressed)
      if (items.length === 0) return []
      for (const item of items) shown.add(item.action.id)
      return [element("div", { className: "unit" }, { role: "group", "aria-label": row.label }, ...items.map(drawButton))]
    }))
    for (const id of buttons.keys()) {
      if (!shown.has(id)) {
        buttons.delete(id)
        presses.delete(id)
      }
    }
    bar.hidden = shown.size === 0
    if (focused?.isConnected) focused.focus({ preventScroll: true })
  }

  let panel: HTMLElement | undefined
  const menuItems = (): ReadonlyArray<readonly ViteHubPageMenuItem[]> => {
    const groups: ViteHubPageMenuItem[][] = []
    let loose: ViteHubPageMenuItem[] = []
    for (const row of rows) {
      const rest = row.actions.filter(item => !item.bar).map(({ action }): ViteHubPageMenuItem => ({
        id: action.id,
        label: action.label,
        ...action.icon ? { icon: action.icon } : {},
        ...action.keys ? { keys: action.keys } : {},
        ...action.pressed === undefined ? {} : { checked: action.pressed },
        ...action.disabled ? { disabled: true } : {},
        press: action.press,
      }))
      if (rest.length === 0) continue
      if (row.actions.length > 1) {
        if (loose.length > 0) groups.push(loose)
        groups.push(rest)
        loose = []
      }
      else loose.push(...rest)
    }
    if (loose.length > 0) groups.push(loose)
    if (rows.length > 0) groups.push([{ id: "customize", label: "Customize pill…", icon: customizePath, press: () => panel?.showPopover() }])
    return [...groups, ...options.items?.() ?? []]
  }
  arrange()
  drawBar()
  const menu = mountViteHubPageMenu({
    ...options.turnOff ? { turnOff: options.turnOff } : {},
    ...options.account ? { account: options.account } : {},
    bar: options.menu,
    pill,
    items: menuItems,
    signal,
  })

  const shape = () => JSON.stringify(rows.map(row => [row.key, row.label, ...row.actions.map(({ action }) => [action.id, action.label, action.keys])]))
  const customize = mountCustomize({
    shadow: menu.shadow,
    button: menu.button,
    pill,
    shortcuts: options.shortcuts,
    reservedKeys: options.reservedKeys ?? [],
    rows: () => rows,
    layout: () => layout,
    saved: () => saved !== undefined,
    change: (next) => {
      saved = next.reset ? layout : undefined
      layout = next.layout
      store(storage, isEmpty(next.layout) ? undefined : next.layout)
      arrange()
      drawBar()
      menu.update()
    },
    undo: () => {
      if (!saved) return
      layout = saved
      saved = undefined
      store(storage, layout)
      arrange()
      drawBar()
      menu.update()
    },
    signal,
  })
  panel = customize.panel
  const refresh = () => {
    const before = shape()
    arrange()
    drawBar()
    menu.update()
    if (before !== shape()) customize.draw()
  }
  addEventListener("storage", (event) => {
    if (event.key !== storage && event.key !== null) return
    layout = readStored(storage)
    saved = undefined
    arrange()
    drawBar()
    menu.update()
    customize.draw()
  }, { signal })
  narrow.addEventListener("change", refresh, { signal })
  const shortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
    const key = shortcutKey(event)
    if (!key || customize.panel.matches(":popover-open")) return
    return rows.flatMap(row => row.actions).find(({ action }) =>
      action.keys === key && !action.disabled && Object.hasOwn(shortcuts, action.id))?.action
  }
  return { update: refresh, shortcut }
}

function shortcutKey(event: KeyboardEvent) {
  if (!/^[a-z]$/i.test(event.key)) return
  return (event.shiftKey ? "Shift+" : "") + event.key.toUpperCase()
}

interface CustomizeOptions {
  shortcuts: ViteHubPageActionsOptions["shortcuts"]
  reservedKeys: readonly string[]
  shadow: ShadowRoot
  button: HTMLButtonElement
  pill: HTMLElement | null
  rows: () => ViteHubPageActionRow[]
  layout: () => ViteHubPageActionsLayout
  saved: () => boolean
  change: (next: { layout: ViteHubPageActionsLayout, reset?: true }) => void
  undo: () => void
  signal: AbortSignal
}

function mountCustomize(options: CustomizeOptions): { panel: HTMLElement, draw: () => void } {
  const { shadow, signal } = options
  const panel = element("div", { id: "customize", className: "customize" }, { popover: "auto", role: "dialog", "aria-label": "Customize pill" })
  const said = element("p", { className: "said" }, { role: "status" })
  shadow.append(element("style", { textContent: panelStyles }), panel)
  wireViteHubPageMenu({ menu: panel, button: options.button, pill: options.pill, beforeOpen: () => draw(), keys: false, signal })

  const update = (change: (layout: Required<ViteHubPageActionsLayout>) => void) => {
    const current = options.layout()
    const next = { ...current, shortcuts: { ...current.shortcuts }, bar: { ...current.bar }, named: { ...current.named } }
    change(next)
    options.change({ layout: next })
  }
  const move = (key: string, to: number) => {
    const visible = new Set(options.rows().map(row => row.key))
    const reordered = [...visible].filter(other => other !== key)
    reordered.splice(to, 0, key)
    update((layout) => {
      layout.order = [...new Set(layout.order)].map(other => visible.has(other) ? reordered.shift()! : other)
      layout.order.push(...reordered)
    })
    const rows = options.rows()
    const row = rows.find(other => other.key === key)
    said.textContent = `${row?.label ?? key} moved to position ${rows.findIndex(other => other.key === key) + 1} of ${rows.length}`
  }

  const nameToggle = (item: ViteHubPageActionRow["actions"][number]) => {
    const { action } = item
    const toggle = element("button", { type: "button", className: "aa", textContent: "Aa", disabled: !item.bar || !action.icon }, {
      "data-named": action.id,
      "aria-pressed": String(item.named || !action.icon),
      "aria-label": `Show the name of ${action.label} in the bar`,
    })
    toggle.title = item.named ? "The bar shows the name and the icon. Press to show the icon only" : "The bar shows the icon only. Press to show the name"
    return toggle
  }
  const keyControl = (action: ViteHubPageAction) => {
    if (!Object.hasOwn(options.shortcuts ?? {}, action.id)) return action.keys ? [element("kbd", { textContent: action.keys })] : []
    return [element("button", { type: "button", title: "Press a letter, with or without Shift. Backspace clears it." }, {
      "data-shortcut": action.id,
      "aria-label": `Shortcut for ${action.label}: ${action.keys || "None"}`,
    }, element("kbd", { textContent: action.keys || "–" }))]
  }
  const line = (item: ViteHubPageActionRow["actions"][number], grip?: HTMLElement) => element("div", { className: "line" }, {},
    ...grip ? [grip] : [],
    element("label", {}, {},
      element("input", { type: "checkbox", checked: item.bar }, { "data-check": item.action.id }),
      ...item.action.icon ? [pageActionIcon(item.action.icon)] : [],
      element("span", { textContent: item.action.label })),
    ...keyControl(item.action),
    nameToggle(item))

  const list = element("ul", { className: "rows" })
  const foot = element("div", { className: "foot" })
  const close = element("button", { type: "button" }, { "aria-label": "Close", "data-close": "" }, pageActionIcon(closePath))
  close.title = "Close"
  panel.append(
    element("div", { className: "head" }, {}, element("b", { textContent: "Customize pill" }), close),
    element("p", { className: "hint", textContent: "Checked actions show in the bar, the rest in the menu, in this order. Aa shows the name next to the icon." }),
    ...options.shortcuts ? [element("p", { className: "hint", textContent: "Select a shortcut and press a letter, with or without Shift. Backspace clears it." })] : [],
    list, foot, said)

  let dragging = false
  const draw = (focus?: string) => {
    if (dragging) return
    said.className = "said"
    const rows = options.rows()
    const scroll = list.scrollTop
    list.replaceChildren(...rows.map((row, index) => {
      const grip = element("button", { type: "button", className: "grip" }, {
        "data-grip": row.key,
        "aria-label": `Move ${row.label}, position ${index + 1} of ${rows.length}`,
        title: "Drag, or press the up and down arrows",
      }, pageActionIcon(gripPath))
      const item = element("li", { className: "row" }, { "data-row": row.key })
      if (row.actions.length === 1) item.append(line(row.actions[0]!, grip))
      else {
        const all = row.actions.every(member => member.bar)
        const some = !all && row.actions.some(member => member.bar)
        const check = element("input", { type: "checkbox", checked: all, indeterminate: some }, { "data-check-row": row.key })
        item.append(
          element("div", { className: "line" }, {}, grip, element("label", {}, {}, check, element("span", { textContent: row.label }))),
          element("ul", { className: "members" }, {}, ...row.actions.map(member => element("li", {}, {}, line(member)))),
        )
      }
      return item
    }))
    list.scrollTop = scroll
    const actions = rows.flatMap(row => row.actions)
    const reset = options.saved()
      ? element("button", { type: "button", textContent: "Undo reset" }, { "data-undo": "" })
      : element("button", { type: "button", textContent: "Reset", disabled: isEmpty(options.layout()) }, { "data-reset": "" })
    foot.replaceChildren(`${actions.filter(item => item.bar).length} of ${actions.length} in the bar`, reset)
    if (focus) shadow.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true })
  }

  panel.addEventListener("toggle", (event) => {
    if (event.newState === "open") panel.querySelector<HTMLElement>("input")?.focus({ preventScroll: true })
  }, { signal })
  panel.addEventListener("change", (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement)) return
    const id = input.dataset.check
    const key = input.dataset.checkRow
    if (id) update((layout) => { layout.bar[id] = input.checked })
    else if (key) {
      const row = options.rows().find(other => other.key === key)
      update((layout) => { for (const { action } of row?.actions ?? []) layout.bar[action.id] = input.checked })
    }
    draw(id ? `[data-check="${CSS.escape(id)}"]` : `[data-check-row="${CSS.escape(key ?? "")}"]`)
  }, { signal })
  panel.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null
    if (!target) return
    if (target.dataset.shortcut) target.focus()
    else if (target.hasAttribute("data-close")) panel.hidePopover()
    else if (target.dataset.named) {
      const id = target.dataset.named
      const named = target.getAttribute("aria-pressed") === "true"
      update((layout) => { layout.named[id] = !named })
      draw(`[data-named="${CSS.escape(id)}"]`)
    }
    else if (target.hasAttribute("data-reset")) {
      options.change({ layout: emptyLayout(), reset: true })
      said.textContent = "The pill has its default actions again"
      draw("[data-undo]")
    }
    else if (target.hasAttribute("data-undo")) {
      options.undo()
      said.textContent = "Your layout is back"
      draw("[data-reset]")
    }
  }, { signal })
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation()
      return
    }
    const id = event.target instanceof HTMLElement ? event.target.dataset.shortcut : undefined
    if (id && options.shortcuts) {
      event.stopPropagation()
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
      const key = event.key === "Backspace" || event.key === "Delete" ? "" : shortcutKey(event)
      if (key === undefined) return
      event.preventDefault()
      const bindings = { ...options.shortcuts, ...options.layout().shortcuts }
      if (key && (options.reservedKeys.includes(key) || Object.entries(bindings).some(([other, value]) => other !== id && key === value))) {
        said.className = "hint"
        said.textContent = `${key} is taken. Try another letter or add Shift.`
        return
      }
      update((layout) => {
        if (key === options.shortcuts?.[id]) delete layout.shortcuts[id]
        else layout.shortcuts[id] = key
      })
      said.textContent = key ? `Shortcut set to ${key}` : "Shortcut cleared"
      draw(`[data-shortcut="${CSS.escape(id)}"]`)
      return
    }
    const grip = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-grip]") : null
    if (!grip || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
    event.preventDefault()
    event.stopPropagation()
    const key = grip.dataset.grip!
    const rows = options.rows()
    const to = rows.findIndex(row => row.key === key) + (event.key === "ArrowUp" ? -1 : 1)
    if (to < 0 || to >= rows.length) return
    move(key, to)
    draw(`[data-grip="${CSS.escape(key)}"]`)
  }, { signal })
  sortByPointer(list, {
    start: () => { dragging = true },
    end: (key, to) => {
      dragging = false
      if (key !== undefined && to !== undefined) move(key, to)
      draw()
    },
    signal,
  })
  return { panel, draw: () => draw() }
}

const isEmpty = (layout: ViteHubPageActionsLayout) => layout.order.length === 0 && Object.keys(layout.bar).length === 0 && Object.keys(layout.named).length === 0 && Object.keys(layout.shortcuts ?? {}).length === 0

function sortByPointer(list: HTMLElement, handlers: { start: () => void, end: (key?: string, to?: number) => void, signal: AbortSignal }): void {
  const { signal } = handlers
  let drag: { row: HTMLElement, rows: HTMLElement[], shift: Spring[], from: number, to: number, y: number, boxes: DOMRect[] } | undefined
  list.addEventListener("pointerdown", (event) => {
    const grip = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-grip]") : null
    const row = grip?.closest<HTMLElement>("[data-row]")
    if (!grip || !row || event.button > 0) return
    const rows = [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement)
    const from = rows.indexOf(row)
    const shift = rows.map(other => createSpring(0, value => writeMotionStyle(other, { translate: value ? `0 ${value}px` : null }), springs.snappy))
    drag = { row, rows, shift, from, to: from, y: event.clientY, boxes: rows.map(other => other.getBoundingClientRect()) }
    grip.setPointerCapture(event.pointerId)
    row.classList.add("lifted")
    handlers.start()
  }, { signal })
  list.addEventListener("pointermove", (event) => {
    if (!drag) return
    const { row, rows, shift, from, boxes } = drag
    const moved = event.clientY - drag.y
    row.style.translate = `0 ${moved}px`
    const middle = boxes[from]!.top + boxes[from]!.height / 2 + moved
    let to = from
    for (const [index, box] of boxes.entries()) {
      const center = box.top + box.height / 2
      if (index < from && middle < center) {
        to = index
        break
      }
      if (index > from && middle > center) to = index
    }
    drag.to = to
    const room = boxes[from]!.height
    for (const [index, other] of rows.entries()) {
      if (other === row) continue
      shift[index]!.to(index >= to && index < from ? room : index <= to && index > from ? -room : 0)
    }
  }, { signal })
  const end = () => {
    if (!drag) return
    const { row, shift, from, to } = drag
    drag = undefined
    for (const spring of shift) spring.stop()
    handlers.end(row.dataset.row, from === to ? undefined : to)
  }
  list.addEventListener("pointerup", end, { signal })
  list.addEventListener("pointercancel", end, { signal })
}
