import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import sharp from "sharp"
import { createServer } from "vite"

const root = fileURLToPath(new URL("./page-pill-contrast/", import.meta.url))
const screenshots = process.env.PILL_CONTRAST_SCREENSHOTS
if (screenshots) mkdirSync(screenshots, { recursive: true })

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  root,
  resolve: { alias: { "@vite-hub/ui/motion/core": fileURLToPath(new URL("../../ui/src/motion-core.ts", import.meta.url)) } },
  server: { host: "127.0.0.1", port: Number(process.env.PILL_CONTRAST_PORT ?? 0), fs: { allow: [fileURLToPath(new URL("../../", import.meta.url))] } },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})

const scale = 2
const schemes = ["light", "dark"]
const pages = { light: "#ffffff", dark: "#0a0a0a" }
const states = {
  collapsed: { name: "collapsed hexagon", selector: "vitehub-pill[collapsed]:not([folding])" },
  mark: { name: "hexagon that a page asks for", selector: "vitehub-pill[collapsed]:not([folding])" },
  off: { name: "off mark", selector: "vitehub-tools-off:not([closing])" },
}

function luminance(color) {
  const [r, g, b] = color.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

async function open({ state, page, scheme }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: scale, isMobile: true, hasTouch: true, colorScheme: scheme, reducedMotion: "reduce" })
  const tab = await context.newPage()
  await tab.goto(`${base}?state=${state}&page=${encodeURIComponent(page)}`)
  await tab.waitForSelector(`html[data-ready] ${state === "expanded" ? "vitehub-pill:not([collapsed])" : states[state].selector}`)
  return { context, tab, state }
}

async function ratioOf({ tab }, label) {
  const box = await tab.evaluate(() => {
    const rect = document.querySelector("vitehub-pill,vitehub-tools-off").shadowRoot.querySelector("svg.pill-hexagon,button>svg").getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  })
  const shot = await tab.screenshot({ animations: "disabled" })
  if (screenshots) await sharp(shot).toFile(join(screenshots, `${label}.png`))
  const { data, info } = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x, y) => {
    const offset = (Math.round(y * scale) * info.width + Math.round(x * scale)) * info.channels
    return [data[offset], data[offset + 1], data[offset + 2]]
  }
  return contrast(pixel(box.x + box.width / 2, box.y + box.height / 2), pixel(box.x - 6, box.y + box.height / 2))
}

async function check(t, options, label, minimum = 3) {
  const opened = await open(options)
  try {
    const ratio = await ratioOf(opened, label)
    t.diagnostic(`${label}: ${ratio.toFixed(2)}:1`)
    assert.ok(ratio >= minimum, `${label} has ${ratio.toFixed(2)}:1 contrast with the page`)
    return opened
  }
  finally {
    await opened.context.close()
  }
}

for (const [state, { name }] of Object.entries(states)) {
  for (const scheme of schemes) {
    for (const [tone, page] of Object.entries(pages)) {
      test(`the ${name} has 3:1 contrast with a ${tone} page in the ${scheme} system scheme`, t => check(t, { state, page, scheme }, `${state}-${tone}-page-${scheme}-scheme`))
    }
  }
}

for (const [state, { name }] of Object.entries(states)) {
  for (const scheme of schemes) {
    test(`the ${name} has 3:1 contrast with a page without a color, in the ${scheme} system scheme`, t => check(t, { state, page: "canvas", scheme }, `${state}-canvas-${scheme}-scheme`))
    for (const content of ["dark", "light dark"]) {
      test(`the ${name} has 3:1 contrast with a page whose meta color-scheme is "${content}", in the ${scheme} system scheme`, t => check(t, { state, page: `meta:${content}`, scheme }, `${state}-meta-${content.replace(" ", "-")}-${scheme}-scheme`))
    }
    for (const [tone, page] of Object.entries({ light: "linear-gradient(#ffffff,#e0e0e0)", dark: "linear-gradient(#000000,#262626)" })) {
      test(`the ${name} has 3:1 contrast with a ${tone} gradient page in the ${scheme} system scheme`, t => check(t, { state, page, scheme }, `${state}-${tone}-gradient-${scheme}-scheme`))
    }
  }
}

const changes = {
  "a page that sets its background": [{ page: "#ffffff", scheme: "light" }, "document.documentElement.style.background = '#0a0a0a'", "dark"],
  "a page that sets its background back": [{ page: "#0a0a0a", scheme: "dark" }, "document.documentElement.style.background = '#ffffff'", undefined],
  "a page that sets its body background": [{ page: "#ffffff", scheme: "light" }, "document.body.style.cssText = 'background:#0a0a0a'", "dark"],
  "a page that adds a stylesheet": [{ page: "#ffffff", scheme: "light" }, "document.head.append(Object.assign(document.createElement('style'), { textContent: 'html{background:#0a0a0a !important}' }))", "dark"],
  "a page that follows the system scheme": [{ page: "canvas", scheme: "light" }, "undefined", "dark"],
}

for (const [name, [options, change, tone]] of Object.entries(changes)) {
  for (const state of ["collapsed", "off"]) {
    test(`the ${states[state].name} follows ${name}`, async (t) => {
      const opened = await open({ ...options, state })
      try {
        if (name.includes("system scheme")) await opened.tab.emulateMedia({ colorScheme: "dark" })
        else await opened.tab.evaluate(change)
        await opened.tab.waitForFunction(expected => document.querySelector("vitehub-pill,vitehub-tools-off").getAttribute("page-tone") === (expected ?? null), tone)
        const ratio = await ratioOf(opened, `${state}-change`)
        t.diagnostic(`${state} after ${name}: ${ratio.toFixed(2)}:1`)
        assert.ok(ratio >= 3, `${ratio.toFixed(2)}:1 contrast after the change`)
      }
      finally {
        await opened.context.close()
      }
    })
  }
}

for (const [tone, page] of Object.entries(pages)) {
  test(`the expanded pill looks the same on a ${tone} page`, async () => {
    const opened = await open({ state: "expanded", page, scheme: tone === "light" ? "dark" : "light" })
    try {
      const style = await opened.tab.evaluate(() => {
        const bar = document.querySelector("vitehub-pill").shadowRoot.querySelector("[role=toolbar]")
        const computed = getComputedStyle(bar)
        return { background: computed.backgroundColor, border: computed.borderTopColor }
      })
      assert.deepEqual({ background: style.background, border: style.border }, { background: "rgba(17, 17, 17, 0.92)", border: "rgba(255, 255, 255, 0.12)" })
    }
    finally {
      await opened.context.close()
    }
  })
}

for (const state of Object.keys(states)) {
  test(`the ${states[state].name} leaves the page as it was`, async () => {
    const opened = await open({ state, page: "#0a0a0a", scheme: "light" })
    try {
      const { before, after } = await opened.tab.evaluate(() => ({
        before: window.hostPage,
        after: { head: document.head.innerHTML, html: document.documentElement.getAttributeNames().filter(name => name !== "data-ready").join(), body: document.body.outerHTML },
      }))
      assert.deepEqual(after, before)
    }
    finally {
      await opened.context.close()
    }
  })
}
