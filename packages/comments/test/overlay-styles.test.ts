import { expect, it } from "vitest"
import { overlayStyles } from "../src/overlay/styles.ts"

it("leaves the comment field's layout to @vite-hub/ui", () => {
  const selectors = [...overlayStyles.matchAll(/([^{}]+)\{/g)].flatMap((rule) => (rule[1] ?? "").split(",").map((selector) => selector.trim()))
  const fieldParts = selectors.filter((selector) => /\[data-slot="(?:prompt-input-[a-z-]+|comment-composer)"\][^\s>+~]*$/.test(selector))
  expect(fieldParts).toEqual([])
})

it("keeps 44px touch targets and leaves card placement and shape to the shared styles", () => {
  expect(overlayStyles).not.toContain("comment-layer-popover")
  expect(overlayStyles).not.toContain('[data-slot="comment-card"] {')
  expect(overlayStyles).toContain('[data-slot="comment-card"] button { touch-action: manipulation; }')
  expect(overlayStyles).toContain("inset: min(0px, calc((100% - 44px) / 2))")
})
