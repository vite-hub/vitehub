import assert from "node:assert/strict"

/** @param {import("../../workspace-parts.browser.mjs").Harness} harness */
export default function ({ test, open }) {
  for (const theme of ["light", "dark"]) {
    test(`Terminal ANSI badges keep foreground/background contrast in ${theme} mode`, async () => {
      const page = await open("terminal", { theme })
      for (const label of ["Warning", "FAIL"]) {
        const row = page.locator(".xterm-rows > div").filter({ hasText: label })
        const ratio = await row.locator("span").first().evaluate(element => {
          const luminance = (color) => {
            const channels = color.match(/[\d.]+/g).slice(0, 3).map(value => {
              const channel = Number(value) / 255
              return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
            })
            return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
          }
          const { backgroundColor, color } = getComputedStyle(element)
          const foreground = luminance(color)
          const background = luminance(backgroundColor)
          return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
        })
        assert.ok(ratio >= 4.49, `${label} contrast in ${theme} mode: ${ratio.toFixed(2)}:1`)
      }
    })
  }
}
