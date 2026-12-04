import { expect, it } from "vitest"
import { overlayStyles } from "../src/overlay/styles.ts"

it("leaves the comment field's layout to @vite-hub/ui", () => {
  const selectors = [...overlayStyles.matchAll(/([^{}]+)\{/g)].flatMap((rule) => (rule[1] ?? "").split(",").map((selector) => selector.trim()))
  const fieldParts = selectors.filter((selector) => /\[data-slot="(?:prompt-input-[a-z-]+|comment-composer)"\][^\s>+~]*$/.test(selector))
  expect(fieldParts).toEqual([])
})

it("keeps a hairline around a card or a new comment, so it shows on a dark page", () => {
  const popover = /\n\[data-slot="comment-layer-popover"\] \{([^}]*)\}/.exec(overlayStyles)?.[1]
  expect(popover).toMatch(/box-shadow: 0 0 0 1px var\(--vh-bubble-edge, var\(--vh-border\)\),/)
})
