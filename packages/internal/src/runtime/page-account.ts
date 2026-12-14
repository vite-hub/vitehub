/**
 * The menu of the page tools pill: the "More" button at the end of the bar. It holds what a person needs seldom, so the
 * bar keeps only each tool's main action. The menu shows the person who is signed in to the app, with their name and
 * their email, then the items that each tool adds, such as Highlight of Comments, then a way to sign out of this app
 * only. Without a signed-in person and without items, the button does not show.
 *
 * The menu is an auto popover that the button opens with `popovertarget`, so it shows in the top layer (the pill's bar
 * clips everything inside it), and the browser closes it on Escape and on a press outside. It is a menu button of
 * WAI-ARIA: the menu opens with the focus on its first item, the arrow keys move between items, and the focus goes back
 * to the button when the menu closes with the focus in it.
 *
 * The menu has the format of the pill: its surface, hairline, radius, shadow, and type come from the `--vitehub-pill-*`
 * values that the pill sets, so the bar and its menus read as one family.
 *
 * Script places the menu, not CSS anchor positioning: the pill moves along its edge with `translate`, and Firefox
 * ignores the transforms of an anchor (https://webstatus.dev/features/anchor-positioning-transforms).
 *
 * This file runs only in the browser. `tsconfig.browser.json` checks it.
 */
import { installMotion } from "@vite-hub/ui/motion/core"

import { pageActionIcon, viteHubPillMotion } from "./page-pill.ts"
import { viteHubPageToolsLinkParams, viteHubPageToolsQuery, viteHubPillButtonStyles } from "./page-tools-shared.ts"

import type { ViteHubPageAccount } from "./page-tools-shared.ts"

/** One item that a tool adds to the menu of the pill. */
export interface ViteHubPageMenuItem {
  /** A name that is unique in the tool, such as `highlight`. The item has it as `data-item`. */
  id: string
  /** The text of the item, such as `Highlight`. */
  label: string
  /** A 24px SVG path drawn with a 2px stroke, or a solid path filled with the text color. */
  icon?: string | { fill: string }
  /** The key that does the same, as the menu shows it, such as `B`. */
  keys?: string
  /**
   * Whether the tool that the item turns on is on, such as Measure while it measures. With it, the item is a checkbox,
   * and the More button shows a dot while any item is on.
   */
  checked?: boolean
  /** Whether the item cannot run now. It stays in the menu and does nothing. */
  disabled?: boolean
  press: () => void
}

export interface ViteHubPageAccountOptions {
  /** The person who is signed in to the app. Without one, the menu holds only the items of the tools. */
  account?: ViteHubPageAccount
  /** The menu segment of the pill, such as `<vitehub-account slot="vitehub-account">`, a child of the pill. */
  bar: HTMLElement
  /** The pill when the menu is mounted inside a tool's bar rather than in its own slot. */
  pill?: HTMLElement | null
  /** The items of the tools, one group for each tool, in the order of the tools. The menu asks each time it opens. */
  items: () => ReadonlyArray<readonly ViteHubPageMenuItem[]>
  /** Removes the menu when it aborts. */
  signal: AbortSignal
}

/** The menu of the pill, as its owner controls it. */
export interface ViteHubPageMenu {
  /** Reads the items again: call it when a tool changes its items. */
  update: () => void
}

const menuStyles = `[role=menu]{position:fixed;inset:auto;box-sizing:border-box;width:max-content;min-width:min(220px,var(--menu-width));max-width:min(300px,var(--menu-width));margin:0;padding:4px;overflow:auto;overscroll-behavior:contain;border:1px solid var(--vitehub-pill-line);border-radius:var(--vitehub-pill-radius,12px);background:var(--vitehub-pill-surface,#111);color:var(--vitehub-pill-text);line-height:1.3;box-shadow:var(--vitehub-pill-shadow,0 16px 40px rgb(0 0 0/30%));color-scheme:dark;pointer-events:auto}
[role^=menuitem]{display:flex;width:100%;height:32px;justify-content:flex-start;gap:8px}
[role^=menuitem] svg{width:15px;height:15px;flex:none;color:var(--vitehub-pill-muted)}
[role^=menuitem] span{overflow:hidden;text-overflow:ellipsis}
[role^=menuitem][hidden]{display:none}
[role^=menuitem][aria-disabled=true]{cursor:progress}
[role^=menuitem][data-disabled]{opacity:.4;cursor:default}
[role^=menuitem] .end{display:flex;align-items:center;gap:6px;margin-left:auto;padding-left:16px}
[role^=menuitem] .end svg{color:var(--vitehub-pill-strong)}
[role^=menuitem] kbd{box-sizing:border-box;display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 4px;border-radius:4px;background:rgb(255 255 255/8%);font:500 11px/1 ui-sans-serif,system-ui,sans-serif;color:var(--vitehub-pill-muted)}
[role=menu] hr{height:1px;margin:4px 0;border:0;background:var(--vitehub-pill-line)}
@media(any-pointer:coarse){[role^=menuitem]{height:44px}}
@media(max-width:639px){[role=menu]{width:min(400px,var(--menu-width));max-width:none}}`

const styles = `${viteHubPillButtonStyles}
${menuStyles}
.who{position:relative;align-self:flex-start;width:28px;padding:0;justify-content:center}
.who[data-on]::after{content:"";position:absolute;top:4px;right:4px;width:6px;height:6px;border-radius:50%;background:var(--vitehub-pill-strong)}
.avatar{box-sizing:border-box;display:grid;place-items:center;width:32px;height:32px;flex:none;overflow:hidden;border-radius:50%;background:#404040;color:var(--vitehub-pill-strong);font-size:12px;font-weight:600;line-height:1}
.avatar img{display:block;width:100%;height:100%;object-fit:cover}
.me{display:flex;align-items:center;gap:10px;margin-bottom:4px;padding:8px 8px 10px;border-bottom:1px solid var(--vitehub-pill-line)}
.me div{min-width:0}
.notice{max-width:34ch;margin:0;padding:6px 8px;color:var(--vitehub-pill-muted);white-space:normal;text-wrap:pretty}
.me b,.me small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.me b{color:var(--vitehub-pill-strong);font-weight:500}
.me small{margin-top:2px;color:var(--vitehub-pill-muted);font-size:inherit}
`

const morePath = "M5 12h.01M12 12h.01M19 12h.01"
const checkPath = "M20 6 9 17l-5-5"
const turnOffIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49M14.084 14.158a3 3 0 0 1-4.242-4.242M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143M2 2l20 20"/></svg>`
const signOutIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 17 5-5-5-5M21 12H9M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/></svg>`

/** The first letters of the first two words of a name, such as `AL` for `Ada Lovelace`. */
export function viteHubPageInitials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0] ?? "").join("").toLocaleUpperCase()
}

function avatar(account: ViteHubPageAccount): HTMLElement {
  const element = document.createElement("span")
  element.className = "avatar"
  element.setAttribute("aria-hidden", "true")
  element.textContent = viteHubPageInitials(account.name)
  if (account.image) {
    const image = document.createElement("img")
    image.alt = ""
    image.referrerPolicy = "no-referrer"
    image.src = account.image
    image.addEventListener("load", () => element.replaceChildren(image), { once: true })
  }
  return element
}

function menuItem(icon: string, text: string): { item: HTMLButtonElement, label: HTMLSpanElement } {
  const item = document.createElement("button")
  item.type = "button"
  item.setAttribute("role", "menuitem")
  item.tabIndex = -1
  if (icon) item.insertAdjacentHTML("beforeend", icon)
  const label = document.createElement("span")
  label.textContent = text
  item.append(label)
  return { item, label }
}

function pageWithoutTools(): URL {
  const url = new URL(location.href)
  for (const name of [viteHubPageToolsQuery, ...viteHubPageToolsLinkParams]) url.searchParams.delete(name)
  return url
}

/**
 * Draws the menu button in `bar`. Sign out posts to `account.signOut`, which ends the app session only. Auth's answer
 * clears the `vitehub_session` marker and the `vitehub-tools` hint, so the page reloads without the pill.
 */
export function mountViteHubPageAccount(options: ViteHubPageAccountOptions): ViteHubPageMenu {
  const { update } = mountViteHubPageMenu(options)
  return { update }
}

/**
 * Draws the menu like `mountViteHubPageAccount`, and also gives its shadow root and its button, so another part of the
 * pill, such as the Customize panel of the actions, opens next to the menu.
 */
export function mountViteHubPageMenu(options: ViteHubPageAccountOptions): ViteHubPageMenu & { shadow: ShadowRoot, button: HTMLButtonElement } {
  const { account, bar, pill = bar.parentElement, signal } = options
  const shadow = bar.attachShadow({ mode: "open" })
  signal.addEventListener("abort", installMotion(shadow, viteHubPillMotion), { once: true })
  const style = document.createElement("style")
  style.textContent = styles

  const menu = document.createElement("div")
  menu.id = "account-menu"
  menu.setAttribute("popover", "auto")
  menu.setAttribute("role", "menu")
  menu.setAttribute("aria-label", account?.name ?? "More")

  const button = document.createElement("button")
  button.type = "button"
  button.className = "who"
  button.dataset.motionPress = ""
  button.title = account ? `More. Signed in as ${account.email ? `${account.name} (${account.email})` : account.name}` : "More"
  button.setAttribute("aria-label", account ? `More. Signed in as ${account.name}` : "More")
  button.setAttribute("aria-haspopup", "menu")
  button.setAttribute("aria-expanded", "false")
  button.setAttribute("aria-controls", menu.id)
  button.setAttribute("popovertarget", menu.id)
  button.append(pageActionIcon(morePath))

  const fixed: Node[] = []
  if (account) {
    const me = document.createElement("div")
    me.className = "me"
    me.setAttribute("role", "none")
    const names = document.createElement("div")
    const name = document.createElement("b")
    name.textContent = account.name
    names.append(name)
    if (account.email) {
      const email = document.createElement("small")
      email.textContent = account.email
      names.append(email)
    }
    me.append(avatar(account), names)
    fixed.push(me)
    if (account.notice) {
      const notice = document.createElement("p")
      notice.className = "notice"
      notice.textContent = account.notice
      fixed.push(notice)
    }
  }
  const signOut = account ? menuItem(signOutIcon, `Sign out of ${location.host}`) : undefined
  shadow.append(style, button, menu)

  let open = false
  let redrawOnClose = false
  let entries = new Map<string, ViteHubPageMenuItem>()
  const buttons = new Map<HTMLButtonElement, string>()
  const readGroups = () => {
    const occurrences = new Map<string, number>()
    const groups = options.items().filter(group => group.length > 0).map(group => group.map((entry) => {
      const occurrence = occurrences.get(entry.id) ?? 0
      occurrences.set(entry.id, occurrence + 1)
      return { key: `${occurrence}:${entry.id}`, entry }
    }))
    entries = new Map(groups.flat().map(({ key, entry }) => [key, entry]))
    return groups
  }
  const setDisabled = (item: HTMLButtonElement, entry: ViteHubPageMenuItem | undefined) => {
    const disabled = !entry || entry.disabled === true
    if (disabled) item.setAttribute("aria-disabled", "true")
    else item.removeAttribute("aria-disabled")
    item.toggleAttribute("data-disabled", disabled)
  }
  const draw = () => {
    redrawOnClose = false
    const groups = readGroups()
    buttons.clear()
    bar.hidden = !account && groups.length === 0
    const nodes: Node[] = [...fixed]
    for (const [index, group] of groups.entries()) {
      if (index > 0) nodes.push(Object.assign(document.createElement("hr"), { role: "separator" }))
      for (const { key, entry } of group) {
        const { item } = menuItem("", entry.label)
        if (entry.icon) item.prepend(pageActionIcon(entry.icon))
        item.dataset.item = entry.id
        setDisabled(item, entry)
        buttons.set(item, key)
        if (entry.keys) item.setAttribute("aria-keyshortcuts", entry.keys)
        if (entry.checked !== undefined) {
          item.setAttribute("role", "menuitemcheckbox")
          item.setAttribute("aria-checked", String(entry.checked))
        }
        if (entry.checked || entry.keys) {
          const end = document.createElement("span")
          end.className = "end"
          if (entry.checked) end.append(pageActionIcon(checkPath))
          if (entry.keys) end.append(Object.assign(document.createElement("kbd"), { textContent: entry.keys }))
          item.append(end)
        }
        item.addEventListener("click", () => {
          const current = entries.get(key)
          if (!current || current.disabled) return
          if (open) menu.hidePopover()
          current.press()
        }, { signal })
        nodes.push(item)
      }
    }
    if (signOut) nodes.push(signOut.item)
    menu.replaceChildren(...nodes)
    button.toggleAttribute("data-on", groups.some(group => group.some(({ entry }) => entry.checked)))
  }
  draw()
  wireViteHubPageMenu({ menu, button, pill, beforeOpen: draw, signal })
  if (account && signOut) wireSignOut(account, signOut, signal)
  menu.addEventListener("beforetoggle", (event) => {
    open = event.newState === "open"
    if (!open && redrawOnClose) draw()
  }, { signal })
  return {
    shadow,
    button,
    update: () => {
      if (open) {
        readGroups()
        for (const [item, key] of buttons) setDisabled(item, entries.get(key))
        redrawOnClose = true
      }
      else draw()
    },
  }
}

/**
 * The menu of the pill's exit button for a signed-in person who is not a guest: "Turn off" first, so Enter twice still
 * turns the tools off, then the sign-out of the account menu. Returns the nodes that go next to the button in its shadow
 * root, so the button opens the menu with `popovertarget`.
 */
export function viteHubPageExitMenu(options: { account: ViteHubPageAccount, button: HTMLButtonElement, turnOff: { label: string, press: (keyboard: boolean) => void }, canExit: () => boolean, signal: AbortSignal }): Node[] {
  const { account, button, turnOff, canExit, signal } = options
  const style = document.createElement("style")
  style.textContent = menuStyles
  const menu = document.createElement("vitehub-menu")
  menu.id = "exit-menu"
  menu.setAttribute("popover", "auto")
  menu.setAttribute("role", "menu")
  menu.setAttribute("aria-label", "Turn off tools or sign out")
  const off = menuItem(turnOffIcon, turnOff.label)
  const signOut = menuItem(signOutIcon, `Sign out of ${location.host}`)
  menu.append(off.item, signOut.item)
  const label = "Turn off tools or sign out"
  button.setAttribute("aria-label", label)
  button.title = label
  button.setAttribute("aria-haspopup", "menu")
  button.setAttribute("aria-expanded", "false")
  button.setAttribute("aria-controls", menu.id)
  button.setAttribute("popovertarget", menu.id)
  const host = button.getRootNode()
  wireViteHubPageMenu({ menu, button, pill: host instanceof ShadowRoot && host.host instanceof HTMLElement ? host.host : null, signal })
  off.item.addEventListener("click", (event) => {
    menu.hidePopover()
    turnOff.press(event.detail === 0)
  }, { signal })
  wireSignOut(account, signOut, signal, canExit)
  return [style, menu]
}

/**
 * Places `menu`, an auto popover, next to `button` on the pill's inner side, and closes it when the pill moves or folds.
 * A menu (the default) also moves the focus with the arrow keys and closes on Tab. A panel with its own controls, such as
 * Customize, sets `keys: false`.
 */
export function wireViteHubPageMenu(options: { menu: HTMLElement, button: HTMLButtonElement, pill: HTMLElement | null, beforeOpen?: () => void, keys?: boolean, signal: AbortSignal }): void {
  const { menu, button, pill, signal, keys = true } = options
  const close = () => {
    if (button.getAttribute("aria-expanded") === "true") menu.hidePopover()
  }
  const active = () => {
    const root = menu.getRootNode()
    return root instanceof ShadowRoot || root instanceof Document ? root.activeElement : null
  }
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")].filter(item => !item.hidden)
  const dock = () => pill?.getAttribute("edge") ?? "bottom"
  const place = (edge: string) => {
    const width = document.documentElement.clientWidth
    const height = document.documentElement.clientHeight
    const around = (pill ?? button).getBoundingClientRect()
    const box = button.getBoundingClientRect()
    const place = { top: "auto", right: "auto", bottom: "auto", left: "auto" }
    let verticalInset: number
    let availableWidth = width - 16
    if (edge === "bottom" || edge === "top") {
      place.right = `${Math.max(8, width - box.right)}px`
      verticalInset = edge === "bottom" ? height - around.top + 8 : around.bottom + 8
      place[edge] = `${verticalInset}px`
    }
    else {
      const vertical = box.top < height / 2 ? "top" : "bottom"
      verticalInset = Math.max(8, vertical === "top" ? box.top : height - box.bottom)
      place[vertical] = `${verticalInset}px`
      const horizontal = edge === "left" ? "left" : "right"
      const horizontalInset = horizontal === "left" ? around.right + 8 : width - around.left + 8
      place[horizontal] = `${horizontalInset}px`
      availableWidth = width - horizontalInset - 8
    }
    Object.assign(menu.style, place)
    menu.style.maxHeight = `${Math.max(0, height - verticalInset - 8)}px`
    menu.style.setProperty("--menu-width", `${Math.max(0, availableWidth)}px`)
  }
  const clamp = (edge: string) => {
    if (edge !== "bottom" && edge !== "top") return
    const width = document.documentElement.clientWidth
    const box = button.getBoundingClientRect()
    const menuWidth = menu.getBoundingClientRect().width
    const around = (pill ?? button).getBoundingClientRect()
    const start = width < 640 ? around.left + (around.width - menuWidth) / 2 : box.right - menuWidth
    menu.style.right = "auto"
    menu.style.left = `${Math.max(8, Math.min(start, width - menuWidth - 8))}px`
  }

  menu.addEventListener("beforetoggle", (event) => {
    if (event.newState === "closed") {
      if (menu.contains(active())) button.focus({ preventScroll: true })
      return
    }
    options.beforeOpen?.()
    const edge = dock()
    place(edge)
    requestAnimationFrame(() => clamp(edge))
  }, { signal })
  menu.addEventListener("toggle", (event) => {
    const opened = event.newState === "open"
    button.setAttribute("aria-expanded", String(opened))
    if (opened) {
      menu.scrollTop = 0
      items()[0]?.focus({ preventScroll: true })
    }
  }, { signal })
  window.addEventListener("resize", () => {
    if (button.getAttribute("aria-expanded") !== "true") return
    const edge = dock()
    place(edge)
    clamp(edge)
  }, { signal })
  if (keys) menu.addEventListener("keydown", (event) => {
    const list = items()
    const at = list.findIndex(item => item === active())
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : undefined
    if (next !== undefined) {
      event.preventDefault()
      list[(next + list.length) % list.length]?.focus()
    }
    else if (event.key === "Escape") event.stopPropagation()
    else if (event.key === "Tab") close()
  }, { signal })

  if (pill) {
    const watched = new MutationObserver((records) => {
      if (records.some(record => record.oldValue !== pill.getAttribute(record.attributeName ?? ""))) close()
    })
    watched.observe(pill, { attributes: true, attributeOldValue: true, attributeFilter: ["collapsed", "dragging", "edge"] })
    signal.addEventListener("abort", () => watched.disconnect(), { once: true })
  }
  signal.addEventListener("abort", close, { once: true })
}

function wireSignOut(account: ViteHubPageAccount, signOut: { item: HTMLButtonElement, label: HTMLSpanElement }, signal: AbortSignal, canSignOut?: () => boolean): void {
  signOut.item.addEventListener("click", async () => {
    if (signOut.item.getAttribute("aria-disabled") === "true" || canSignOut?.() === false) return
    signOut.item.setAttribute("aria-disabled", "true")
    signOut.label.textContent = "Signing out…"
    const response = await fetch(account.signOut, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" }).catch((error: unknown) => error)
    if (!(response instanceof Response) || !response.ok) {
      console.error("[vitehub] The sign-out failed. The session stays.", response instanceof Response ? `The sign-out answered ${response.status}.` : response)
      signOut.item.removeAttribute("aria-disabled")
      signOut.label.textContent = "Could not sign out. Try again"
      return
    }
    const url = pageWithoutTools()
    if (url.href === location.href) location.reload()
    else location.replace(url)
  }, { signal })
}
