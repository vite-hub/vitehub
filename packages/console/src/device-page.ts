import { deviceScript } from "./device-page.injected.ts"
import { mark, renderStandalonePage } from "./oauth-page.ts"

const icon = (paths: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const bot = icon(`<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>`)
const check = icon(`<path d="M20 6 9 17l-5-5"/>`)
const copy = icon(`<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>`)

const styles = `
form { display: flex; gap: 0.5rem; }
input, select { flex: 1; min-width: 0; height: 2.5rem; padding: 0 0.75rem; border: 1px solid var(--border-accented); border-radius: 0.375rem; background: var(--bg); color: var(--highlighted); font: inherit; }
input:focus-visible, select:focus-visible { outline: none; border-color: var(--focus); box-shadow: inset 0 0 0 1px var(--focus); }
@media (pointer: coarse) { input, select { height: 2.75rem; font-size: 1rem; } }
#code { font-family: var(--mono); letter-spacing: 0.08em; text-transform: uppercase; }
#code-shown { color: var(--highlighted); font-family: var(--mono); font-size: 1.5rem; line-height: 2rem; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: 0.08em; }
#request { display: grid; gap: 1.25rem; }
#request .panel { display: grid; gap: 0; padding: 0; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: 2.75rem; padding: 0.5rem 0.75rem; }
.row + .row, .row + .note { border-top: 1px solid var(--border); }
.row > :first-child { flex: none; color: var(--muted); }
.row > :not(:first-child) { min-width: 0; color: var(--highlighted); text-align: end; overflow-wrap: anywhere; }
.row select { flex: 0 1 12rem; height: 2rem; }
@media (pointer: coarse) { .row select { height: 2.75rem; } }
#request .note { padding: 0.625rem 0.75rem; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.authorized main { justify-items: center; text-align: center; }
.authorized .intro { justify-items: center; }
.authorized main > svg { display: none; }
#done { display: flex; align-items: center; gap: 0.75rem; }
.disc { display: grid; place-items: center; width: 3rem; height: 3rem; overflow: hidden; border-radius: 50%; box-shadow: inset 0 0 0 1px var(--border-accented); color: var(--highlighted); font-weight: 600; }
#logo svg { width: 1.25rem; height: 1.25rem; }
#avatar img { width: 100%; height: 100%; object-fit: cover; }
#tick { display: grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 50%; background: var(--primary); color: var(--inverted); }
#tick svg { width: 0.875rem; height: 0.875rem; stroke-width: 3; }
#onboard { position: relative; gap: 0.75rem; min-width: 17rem; height: 3rem; padding: 0 0.5rem 0 0.5rem; border-radius: 999px; background: transparent; color: var(--highlighted); box-shadow: inset 0 0 0 1px var(--border-accented); transition: scale 150ms ease-out, background-color 150ms ease-out; }
#onboard:active { scale: 0.97; }
@media (hover: hover) { #onboard:hover { opacity: 1; background: var(--bg-elevated); } }
#onboard .ring { position: relative; display: grid; place-items: center; width: 2rem; height: 2rem; flex: none; }
#onboard .ring svg { width: 1.125rem; height: 1.125rem; }
#onboard .ring svg.arc { position: absolute; inset: 0; width: 2rem; height: 2rem; rotate: -90deg; fill: none; stroke-width: 2; }
.arc circle { stroke-linecap: round; }
.arc circle:first-child { stroke: var(--border); }
.arc circle:last-child { stroke: var(--focus); stroke-dasharray: 94.25; stroke-dashoffset: 94.25; }
#onboard[data-state=copied] .arc circle:last-child { stroke-dashoffset: 0; transition: stroke-dashoffset 2400ms linear; }
#onboard .label, #onboard .icon { display: grid; }
#onboard .label { flex: 1; justify-items: start; font-weight: 500; }
#onboard .icon { place-items: center; width: 2rem; height: 2rem; color: var(--muted); }
#onboard .label > *, #onboard .icon > * { grid-area: 1 / 1; display: grid; transition: opacity 200ms ease-out, filter 200ms ease-out, transform 200ms ease-out; }
#onboard .label > :last-child, #onboard .icon > :last-child, #onboard[data-state=copied] .label > :first-child, #onboard[data-state=copied] .icon > :first-child { opacity: 0; filter: blur(4px); transform: translateY(0.25rem); }
#onboard[data-state=copied] .label > :last-child, #onboard[data-state=copied] .icon > :last-child { opacity: 1; filter: none; transform: none; }
#onboard .icon svg { width: 1rem; height: 1rem; }
@keyframes rise { from { opacity: 0; transform: translateY(0.5rem); filter: blur(4px); } }
@keyframes pop { from { opacity: 0; scale: 0.6; } }
#done > * { animation: pop 400ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards; }
#done > :nth-child(2) { animation-delay: 120ms; }
#done > :nth-child(3) { animation-delay: 240ms; }
.authorized .intro { animation: rise 500ms cubic-bezier(0.2, 0.8, 0.2, 1) 300ms backwards; }
#onboard:not([hidden]) { animation: rise 500ms cubic-bezier(0.2, 0.8, 0.2, 1) 450ms backwards; }
@media (prefers-reduced-motion: reduce) { #done > *, .authorized .intro, #onboard:not([hidden]) { animation: none; } #onboard, #onboard .label > *, #onboard .icon > *, #onboard .arc circle { transition: none !important; filter: none !important; } }
`

export function renderDevicePage(): Response {
  return renderStandalonePage({
    title: "Connect the ViteHub CLI",
    script: deviceScript,
    styles,
    images: "https://avatars.githubusercontent.com",
    body: `      <div id="done" hidden>
        <span id="logo" class="disc">${mark}</span>
        <span id="tick">${check}</span>
        <span id="avatar" class="disc"></span>
      </div>
      <div class="intro">
        <h1 tabindex="-1">Connect the ViteHub CLI</h1>
        <p id="text">One moment.</p>
      </div>
      <form id="code-form" hidden>
        <input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-1234" aria-label="Code" required>
        <button type="submit">Continue</button>
      </form>
      <div id="request" hidden>
        <p id="code-shown"></p>
        <div class="panel">
          <div class="row"><span>Requested by</span><span id="client"></span></div>
          <div class="row"><span>Default team</span><span id="team-name"></span><select id="team" aria-label="Default team" hidden></select></div>
          <p class="note">For 90 days, the CLI's API key acts as you in every team that you are in. The default team does not limit access.</p>
        </div>
      </div>
      <div id="buttons" class="actions"></div>
      <button id="onboard" type="button" data-state="idle" aria-label="Copy the prompt that sets up ViteHub in your coding agent" hidden>
        <span class="ring"><svg class="arc" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15"/><circle cx="16" cy="16" r="15"/></svg>${bot}</span>
        <span class="label"><span>Onboard Your Agent</span><span>Prompt copied</span></span>
        <span class="icon"><span>${copy}</span><span>${check}</span></span>
      </button>
      <textarea id="onboard-prompt" aria-label="Agent setup prompt" rows="4" readonly hidden></textarea>
      <p id="after" class="note" hidden>To revoke the CLI's key, open <a href="/settings#vitehub-settings-api-keys">API keys</a> in Account settings.</p>
      <p id="sign-in" hidden>New to ViteHub? <a href="/" target="_blank" rel="noopener">Create an account</a>, then sign in here.</p>
      <p role="status" class="sr-only"></p>
      <p role="alert" hidden></p>`,
  })
}
