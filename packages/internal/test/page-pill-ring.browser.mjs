import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium, firefox } from "playwright-core"
import sharp from "sharp"
import { createServer } from "vite"

const root = fileURLToPath(new URL("./page-pill-ring/", import.meta.url))
const screenshots = process.env.PILL_RING_SCREENSHOTS
if (screenshots) mkdirSync(screenshots, { recursive: true })

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  root,
  resolve: { alias: { "@vite-hub/ui/motion/core": fileURLToPath(new URL("../../ui/src/motion-core.ts", import.meta.url)) } },
  server: { host: "127.0.0.1", port: Number(process.env.PILL_RING_PORT ?? 0), fs: { allow: [fileURLToPath(new URL("../../", import.meta.url))] } },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browsers = { chromium: await chromium.launch(), firefox: await firefox.launch() }
after(async () => {
  await Promise.all(Object.values(browsers).map(browser => browser.close()))
  await server.close()
})

const edgeLength = Math.hypot(4.158, 7.312)
const sides = {
  top: { at: [10, 0], normal: [0, -1] },
  "upper right": { at: [17.655, 4.5], normal: [7.312 / edgeLength, -4.158 / edgeLength] },
  "lower right": { at: [17.655, 13.5], normal: [7.312 / edgeLength, 4.158 / edgeLength] },
  bottom: { at: [10, 18], normal: [0, 1] },
  "lower left": { at: [2.3, 13.5], normal: [-7.312 / edgeLength, 4.158 / edgeLength] },
  "upper left": { at: [2.3, 4.5], normal: [-7.312 / edgeLength, -4.158 / edgeLength] },
}

async function collapsedPill(name, scale, edge, page = "#000") {
  const context = await browsers[name].newContext({ viewport: { width: 480, height: 320 }, deviceScaleFactor: scale, reducedMotion: "reduce" })
  const tab = await context.newPage()
  await tab.goto(`${base}?edge=${edge}&page=${encodeURIComponent(page)}`)
  await tab.waitForSelector("ring-pill[data-ready][collapsed]:not([folding])")
  const box = await tab.evaluate(() => {
    const rect = document.querySelector("ring-pill").shadowRoot.querySelector(".pill-hexagon").getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  })
  return { context, tab, box }
}

async function ringThickness(tab, box, scale) {
  const { data, info } = await sharp(await tab.screenshot({ animations: "disabled" })).removeAlpha().raw().toBuffer({ resolveWithFile: false, resolveWithObject: true })
  const light = (x, y) => {
    const px = Math.min(info.width - 1, Math.max(0, Math.round(x)))
    const py = Math.min(info.height - 1, Math.max(0, Math.round(y)))
    const offset = (py * info.width + px) * info.channels
    return (data[offset] + data[offset + 1] + data[offset + 2]) / 3
  }
  const fill = light((box.x + box.width / 2) * scale, (box.y + box.height / 2) * scale)
  const ring = 158
  const unit = box.width / 20
  const step = 0.125
  return Object.fromEntries(Object.entries(sides).map(([side, { at, normal }]) => {
    const cx = (box.x + at[0] * unit) * scale
    const cy = (box.y + at[1] * unit) * scale
    let thickness = 0
    for (const along of [-1.5, 0, 1.5]) {
      const ax = cx - normal[1] * along * scale
      const ay = cy + normal[0] * along * scale
      for (let d = -5 * scale; d <= 4 * scale; d += step) {
        const value = light(ax + normal[0] * d, ay + normal[1] * d)
        thickness += Math.min(1, Math.max(0, (value - fill) / (ring - fill))) * step
      }
    }
    return [side, thickness / 3]
  }))
}

for (const name of Object.keys(browsers)) {
  for (const scale of [1, 2]) {
    for (const edge of ["bottom", "left"]) {
      test(`the collapsed hexagon has an even ring on a black page in ${name} at ${scale}x, docked ${edge}`, async (t) => {
        const { context, tab, box } = await collapsedPill(name, scale, edge)
        try {
          if (screenshots) await tab.screenshot({ path: join(screenshots, `${name}-${scale}x-${edge}.png`), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 10 } })
          const thickness = await ringThickness(tab, box, scale)
          const summary = Object.entries(thickness).map(([side, value]) => `${side} ${value.toFixed(2)}`).join(", ")
          t.diagnostic(summary)
          for (const [side, value] of Object.entries(thickness)) assert.ok(value >= scale * 0.6, `no ring on the ${side} side (${summary})`)
          const values = Object.values(thickness)
          assert.ok(Math.max(...values) - Math.min(...values) <= 1, `the ring is uneven: ${summary}`)
        }
        finally {
          await context.close()
        }
      })
    }
  }
}
