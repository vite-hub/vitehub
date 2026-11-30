import { channelSimulatorClient } from "./client.injected.ts"
import { discordSkin } from "./discord.ts"
import { escapeHtml } from "./html.ts"
import { slackSkin } from "./slack.ts"
import { teamsSkin } from "./teams.ts"
import { telegramSkin } from "./telegram.ts"

import type { SimulatorConfig, SimulatorSkin } from "./types.ts"

/** The chat apps that the simulator can draw. */
export const simulatorPlatforms = ["discord", "slack", "teams", "telegram"] as const

/** A chat app that the simulator can draw. */
export type SimulatorPlatform = typeof simulatorPlatforms[number]

const skins: Record<SimulatorPlatform, SimulatorSkin> = {
  discord: discordSkin,
  slack: slackSkin,
  teams: teamsSkin,
  telegram: telegramSkin,
}

/** Whether `value` names a chat app that the simulator can draw, such as a Channel kind. */
export function isSimulatorPlatform(value: string): value is SimulatorPlatform {
  return Object.hasOwn(skins, value)
}

/** One message on the page. `at` defaults to the time the page renders. */
export interface SimulatorPageMessage {
  at?: Date | string
  role: "assistant" | "user"
  text: string
}

/**
 * A link in the top bar to a simulator page. The label is the name of the chat app, with `name` in brackets when it is
 * set. Set `current` on the link to this page.
 */
export interface SimulatorPageLink {
  current?: boolean
  href: string
  name?: string
  platform: SimulatorPlatform
}

export interface SimulatorPageOptions {
  /** The name of the Agent or bot on the other side of the chat. */
  agent: string
  /** Links to other simulator pages. The top bar shows them when there are two or more. */
  links?: readonly SimulatorPageLink[]
  /** The messages that the page shows when it opens. */
  messages?: readonly SimulatorPageMessage[]
  platform: SimulatorPlatform
  /**
   * The chat route, such as a simulated Channel's webhook route. The page POSTs each message to it as an AI SDK chat
   * request and shows the reply as it streams. Without a route, the page only shows `messages`.
   */
  route?: string
  /**
   * The color theme. Without it, the page follows the system light or dark theme. Set it when the page is in an iframe
   * on a site with its own theme switch, because a browser gives the iframe the system theme. Discord is always dark.
   */
  theme?: "dark" | "light"
  /** The name of the person who chats with the Agent. Defaults to `You`. */
  user?: string
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c")
}

const sharedCss = `
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
.sim-strip { flex: none; display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 8px; font-size: 11px; line-height: 14px; white-space: nowrap; background: var(--sim-strip-bg); color: var(--sim-strip-text); }
.sim-strip .sim-label { flex: none; }
[data-embed] .sim-strip { height: 20px; }
.sim-root { flex: 1; min-height: 0; }
.sim-error { display: flex; align-items: center; gap: 12px; margin: 8px 16px; padding: 8px 12px; border: 1px solid var(--sim-line); border-left: 4px solid #d93f3f; border-radius: 6px; background: var(--sim-surface); color: var(--sim-text); font-size: 14px; line-height: 20px; overflow-wrap: anywhere; }
.sim-error:empty { display: none; }
.sim-error button { flex: none; margin-left: auto; min-height: 32px; padding: 0 12px; border: 1px solid currentColor; border-radius: 6px; background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
.sim-error button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
form[aria-busy="true"] .send { opacity: .4; cursor: progress; }
#input { field-sizing: content; min-width: 0; }
#input:disabled { cursor: not-allowed; }
form:has(#input:disabled) .send { visibility: hidden; }
@media (pointer: coarse) { .sim-error button { min-height: 44px; } }
.sim-switch { display: flex; align-items: center; min-width: 0; margin-left: auto; overflow-x: auto; }
.sim-switch .sim-links { display: flex; }
.sim-switch a { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; color: inherit; text-decoration: none; }
.sim-switch a[href]:hover { text-decoration: underline; }
.sim-switch a[aria-current] { font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
.sim-switch select { display: none; max-width: 100%; height: 20px; padding: 0 2px; border: 1px solid currentColor; border-radius: 4px; background: none; color: inherit; font: inherit; }
.sim-switch select option { color: initial; }
@media (pointer: coarse) { :root:not([data-embed]) .sim-strip:has(.sim-switch) { height: auto; min-height: 44px; } .sim-switch a, .sim-switch select { min-height: 44px; } }
@media (max-width: 480px) { .sim-switch .sim-links { display: none; } .sim-switch select { display: block; } :root:not([data-embed]) .sim-strip:has(.sim-switch) .sim-optional { display: none; } }
[data-embed] .sim-switch { display: none; }
`

const embedScript = "<script>if(self!==top)document.documentElement.dataset.embed=\"\"</script>"

function themedCss(css: string, theme: SimulatorPageOptions["theme"]): string {
  if (!theme) return css
  return css.replace(/@media\s*\(prefers-color-scheme:\s*dark\)/g, theme === "dark" ? "@media all" : "@media not all")
}

function switcherHtml(links: readonly SimulatorPageLink[]): string {
  if (links.length < 2) return ""
  const entries = links.map(({ current, href, name, platform }) => {
    const label = skins[platform].platform
    return { current, href: escapeHtml(href), label: escapeHtml(name ? `${label} (${name})` : label) }
  })
  const anchors = entries.map(entry => entry.current ? `<a aria-current="page">${entry.label}</a>` : `<a href="${entry.href}">${entry.label}</a>`).join("")
  const options = entries.map(entry => `<option value="${entry.href}"${entry.current ? " selected" : ""}>${entry.label}</option>`).join("")
  return `<nav class="sim-switch" aria-label="Simulated Channels"><span class="sim-links">${anchors}</span><select aria-label="Simulated Channel" onchange="location.href=this.value">${options}</select></nav>`
}

/**
 * A full HTML page that looks like a direct message with `agent` in Slack, Discord, Microsoft Teams, or Telegram.
 * It uses no logo, font, or asset of the chat app, and a strip at the top says that it is an unofficial simulator.
 * It loads no network fonts, images, or scripts, and follows the system light or dark theme unless `theme` is set.
 *
 * With `route`, the page is a live chat: it POSTs each message as an AI SDK chat request and streams the reply. In an
 * iframe, it hides the app chrome and posts `{ type: "vitehub:channel-reply" }` to its parent when a reply ends.
 */
export function renderSimulatorPage(options: SimulatorPageOptions): string {
  const skin = skins[options.platform]
  const now = new Date()
  const config: SimulatorConfig = {
    agent: options.agent,
    messages: (options.messages ?? []).map(message => ({ at: new Date(message.at ?? now).toISOString(), role: message.role, text: message.text })),
    platform: skin.platform,
    route: options.route,
    user: options.user ?? "You",
  }
  const script = `(${channelSimulatorClient.toString()})(${scriptJson(config)}, { message: ${skin.message.toString()}, update: ${skin.update.toString()} }, document, window)`
    .replace(/<\/(script)/gi, "<\\/$1")
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(`${options.agent} · ${skin.platform} simulator (unofficial)`)}</title>
${embedScript}
<style>${sharedCss}${themedCss(skin.css, options.theme)}</style>
</head>
<body>
<div class="sim-strip"><span class="sim-label">Unofficial <span class="sim-optional">simulator </span>· not affiliated with ${escapeHtml(skin.platform)}</span>${switcherHtml(options.links ?? [])}</div>
<div class="sim-root">
${skin.body(config)}
</div>
<script type="module">${script}</script>
</body>
</html>
`
}
