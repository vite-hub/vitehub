import { oauthPageScript as script } from "./oauth-page.injected.ts"
export { passkeyHelpers } from "./oauth-page.injected.ts"

/** Where the Console serves Geist and Geist Mono (`vite.config.ts`). */
export const consoleFontsPath = "/fonts"

const latin = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"
const latinExtended = "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF"

/** The Geist file that every standalone page needs first, preloaded so the heading does not swap fonts. */
export const standalonePageFont = `${consoleFontsPath}/geist/geist-latin-wght-normal.woff2`

function fontFace(family: string, file: string, range: string): string {
  return `@font-face { font-display: swap; font-family: "${family}"; font-style: normal; font-weight: 100 900; src: url("${consoleFontsPath}/${file}") format("woff2-variations"); unicode-range: ${range}; }`
}

/**
 * The look of the Console sign-in page (console-project-gate.vue): Geist, the theme's page and text tokens, a column
 * pinned near the top, 40px buttons, and the theme's blue focus ring. The token values match `@vite-hub/kit/styles/tokens.css`.
 */
export const standalonePageStyles = `
${fontFace("Geist Variable", "geist/geist-latin-wght-normal.woff2", latin)}
${fontFace("Geist Variable", "geist/geist-latin-ext-wght-normal.woff2", latinExtended)}
${fontFace("Geist Mono Variable", "geist-mono/geist-mono-latin-wght-normal.woff2", latin)}
${fontFace("Geist Mono Variable", "geist-mono/geist-mono-latin-ext-wght-normal.woff2", latinExtended)}
:root {
  color-scheme: light dark;
  --bg: light-dark(oklch(1 0 0), oklch(0.145 0 0));
  --bg-elevated: light-dark(oklch(0.97 0 0), rgb(255 255 255 / 5%));
  --border: light-dark(oklch(0.922 0 0), rgb(255 255 255 / 10%));
  --border-accented: light-dark(oklch(0.87 0 0), rgb(255 255 255 / 16%));
  --text: light-dark(oklch(0.371 0 0), oklch(0.87 0 0));
  --muted: light-dark(oklch(0.5 0 0), oklch(0.708 0 0));
  --highlighted: light-dark(oklch(0.205 0 0), oklch(0.985 0 0));
  --inverted: light-dark(oklch(1 0 0), oklch(0.145 0 0));
  --primary: light-dark(oklch(0.205 0 0), oklch(0.985 0 0));
  --focus: light-dark(oklch(0.588 0.158 241.966), oklch(0.746 0.16 232.661));
  --error: light-dark(oklch(0.505 0.213 27.518), oklch(0.704 0.191 22.216));
  --sans: "Geist Variable", "Geist", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --mono: "Geist Mono Variable", "Geist Mono", ui-monospace, "SF Mono", Menlo, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; align-items: start; justify-items: center; padding: min(18dvh, 10rem) 1.5rem 1.5rem; background: var(--bg); color: var(--text); font: 0.875rem/1.25rem var(--sans); -webkit-font-smoothing: antialiased; }
main { width: min(24rem, 100%); display: grid; gap: 1.25rem; }
main > svg { width: 1.5rem; height: 1.5rem; color: var(--highlighted); }
.intro { display: grid; gap: 0.375rem; }
h1 { margin: 0; color: var(--highlighted); font-size: 1.125rem; line-height: 1.5rem; font-weight: 600; text-wrap: balance; overflow-wrap: anywhere; }
h1:focus { outline: none; }
p { margin: 0; color: var(--muted); text-wrap: pretty; overflow-wrap: anywhere; }
code { font-family: var(--mono); font-size: 0.8125rem; color: var(--highlighted); }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
::selection { background: color-mix(in oklab, var(--focus) 24%, transparent); }
.panel { display: flex; align-items: center; gap: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.5rem; }
.who { display: grid; flex: 1; min-width: 0; color: var(--highlighted); }
#email { color: var(--muted); font-size: 0.8125rem; overflow: hidden; text-overflow: ellipsis; }
.actions { display: grid; gap: 0.5rem; }
.actions.pair { grid-template-columns: 1fr 1fr; }
.actions:empty { display: none; }
button { display: inline-flex; align-items: center; justify-content: center; height: 2.5rem; padding: 0 1rem; border: 0; border-radius: 0.375rem; background: var(--primary); color: var(--inverted); font: inherit; font-weight: 500; cursor: pointer; transition: opacity 150ms ease-out, background-color 150ms ease-out; }
button.secondary { background: transparent; color: var(--highlighted); box-shadow: inset 0 0 0 1px var(--border-accented); }
button.link { position: relative; height: auto; padding: 0; background: none; color: var(--muted); font-weight: 400; text-decoration: underline; text-decoration-color: var(--border-accented); text-underline-offset: 0.2em; }
@media (hover: hover) { button:hover { opacity: 0.88; } button.secondary:hover { opacity: 1; background: var(--bg-elevated); } button.link:hover { opacity: 1; color: var(--highlighted); text-decoration-color: currentColor; } }
button:disabled { opacity: 0.5; cursor: default; }
@media (pointer: coarse) { button:not(.link) { height: auto; min-height: 2.75rem; } button.link::after { content: ""; position: absolute; inset: -0.75rem -0.5rem; } }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
.note { font-size: 0.8125rem; line-height: 1.125rem; }
[role=alert] { color: var(--error); }
a { color: var(--highlighted); text-decoration-color: var(--border-accented); text-underline-offset: 0.2em; }
@media (hover: hover) { a:hover { text-decoration-color: currentColor; } }
[hidden] { display: none !important; }
@media (pointer: coarse) { button:not(.link), input, select { min-height: 44px; } }
`

export const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 18" aria-hidden="true"><path fill="currentColor" d="M19.734 8.156 15.576.844A1.66 1.66 0 0 0 14.135 0H5.819C5.226 0 4.677.32 4.38.844L.222 8.156a1.71 1.71 0 0 0 0 1.688l4.158 7.312c.297.523.846.844 1.439.844h8.316c.593 0 1.142-.32 1.438-.844l4.158-7.312c.3-.523.3-1.165.003-1.688Z"/></svg>`

/**
 * A small page of the Console outside the Console app, such as `/oauth` and `/device`: the mark, `body`, and `script`.
 * The script runs with a nonce, and the page sends requests only to the Console origin. The `data-vitehub-page-tools`
 * data block keeps the Console's own page pill off the page, where it would cover the buttons.
 */
export function renderStandalonePage(input: { title: string, body: string, script: string, styles?: string, images?: string }): Response {
  const nonce = crypto.randomUUID()
  const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    <title>${input.title} · ViteHub Console</title>
    <link rel="preload" href="${standalonePageFont}" as="font" type="font/woff2" crossorigin>
    <style>${standalonePageStyles}${input.styles ?? ""}</style>
  </head>
  <body>
    <main>
      ${mark}
${input.body}
    </main>
    <script nonce="${nonce}">${input.script}</script>
    <script type="application/json" data-vitehub-page-tools></script>
  </body>
</html>`
  return new Response(page, {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src 'self'; ${input.images ? `img-src ${input.images}; ` : ""}connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex, nofollow",
    },
  })
}

/** The `/oauth` page. */
export function renderOAuthPage(): Response {
  return renderStandalonePage({
    title: "Connect an agent",
    script,
    body: `      <div class="intro">
        <h1>Connect an agent</h1>
        <p id="text">One moment.</p>
      </div>
      <div id="account" class="panel" hidden>
        <span class="who"><span id="name"></span><span id="email"></span></span>
        <button id="switch" type="button" class="link">Switch account</button>
      </div>
      <p id="redirect" class="note" hidden></p>
      <div id="buttons" class="actions"></div>
      <p id="new" class="note" hidden>New to ViteHub? <a href="/" target="_blank" rel="noopener">Create an account</a>, then sign in here.</p>
      <p role="alert" hidden></p>`,
  })
}
