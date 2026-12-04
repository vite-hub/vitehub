import assert from "node:assert/strict"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"

import { registrySourceStyles } from "../../registry/source-styles.ts"
import { cases } from "./kit-parts/cases.ts"

const root = fileURLToPath(new URL("./kit-parts/", import.meta.url))
const shots = process.env.KIT_PARTS_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const fontDir = name => realpathSync(fileURLToPath(new URL(`../../../kit/node_modules/${name}`, import.meta.url)))

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  plugins: [registrySourceStyles(), tailwindcss(), vue()],
  resolve: {
    alias: [
      { find: /^@fontsource-variable\/geist$/, replacement: `${fontDir("@fontsource-variable/geist")}/index.css` },
      { find: /^@fontsource-variable\/geist-mono$/, replacement: `${fontDir("@fontsource-variable/geist-mono")}/index.css` },
    ],
  },
  root,
  server: { host: "127.0.0.1", port: Number(process.env.KIT_PARTS_TEST_PORT ?? 0), strictPort: true },
})
await server.listen()
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})
const base = server.resolvedUrls.local[0]

for (const width of [1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`every Console combination renders as kit markup, at ${width}px in ${theme}`, { timeout: 120_000 }, async () => {
      const context = await browser.newContext({ viewport: { height: 900, width }, deviceScaleFactor: 1 })
      const page = await context.newPage()
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      page.on("console", message => message.type() === "error" && errors.push(message.text()))
      await page.goto(`${base}?theme=${theme}`)
      await page.waitForFunction(() => window.ready, undefined, { timeout: 60_000 })
      const boxes = await page.$$eval("[data-case]", nodes => nodes.map((node) => {
        const part = node.firstElementChild?.getBoundingClientRect()
        return { id: node.dataset.case, width: part?.width ?? 0, height: part?.height ?? 0 }
      }))
      assert.deepEqual(boxes.map(box => box.id), cases.map(item => item.id), "the page renders every case")
      const hidden = width >= 640 ? cases.filter(item => item.class?.includes("sm:hidden")).map(item => item.id) : []
      assert.deepEqual(boxes.filter(box => !box.width || !box.height).map(box => box.id), hidden, "each case draws a box")
      const pulse = await page.locator("[data-case=skeleton-1] > *").evaluate(element => getComputedStyle(element).animationName)
      assert.notEqual(pulse, "none", "the skeleton pulses")
      if (shots) await page.screenshot({ fullPage: true, path: join(shots, `kit-parts-${width}-${theme}.png`) })
      assert.deepEqual(errors, [], "page errors")
      await context.close()
    })
  }
}
