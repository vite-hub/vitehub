import { deviceScript } from "./device-page.injected.ts"
import { renderStandalonePage } from "./oauth-page.ts"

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
`

export function renderDevicePage(): Response {
  return renderStandalonePage({
    title: "Connect the ViteHub CLI",
    script: deviceScript,
    styles,
    body: `      <div class="intro">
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
      <p id="after" class="note" hidden>To revoke the CLI's key, open <a href="/settings#vitehub-settings-api-keys">API keys</a> in Account settings.</p>
      <p id="sign-in" hidden>New to ViteHub? <a href="/" target="_blank" rel="noopener">Create an account</a>, then sign in here.</p>
      <p role="status" class="sr-only"></p>
      <p role="alert" hidden></p>`,
  })
}
