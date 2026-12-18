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

for (const [state, { name, selector }] of Object.entries(states)) {
  for (const [scheme, page] of Object.entries(pages)) {
    test(`the ${name} has 3:1 contrast with a ${scheme} page on a phone`, async (t) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: scale, isMobile: true, hasTouch: true, colorScheme: scheme, reducedMotion: "reduce" })
      try {
        const tab = await context.newPage()
        await tab.goto(`${base}?state=${state}&page=${encodeURIComponent(page)}`)
        await tab.waitForSelector(`html[data-ready] ${selector}`)
        const box = await tab.evaluate(() => {
          const rect = document.querySelector("vitehub-pill,vitehub-tools-off").shadowRoot.querySelector("svg.pill-hexagon,button>svg").getBoundingClientRect()
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        })
        const shot = await tab.screenshot({ animations: "disabled" })
        if (screenshots) await sharp(shot).toFile(join(screenshots, `${state}-${scheme}.png`))
        const { data, info } = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true })
        const pixel = (x, y) => {
          const offset = (Math.round(y * scale) * info.width + Math.round(x * scale)) * info.channels
          return [data[offset], data[offset + 1], data[offset + 2]]
        }
        const ratio = contrast(pixel(box.x + box.width / 2, box.y + box.height / 2), pixel(8, 8))
        t.diagnostic(`${name} on a ${scheme} page: ${ratio.toFixed(2)}:1`)
        assert.ok(ratio >= 3, `the fill of the ${name} has ${ratio.toFixed(2)}:1 contrast with the ${scheme} page`)
      }
      finally {
        await context.close()
      }
    })
  }
}
