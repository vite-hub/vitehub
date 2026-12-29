import { expect, it } from "vitest"

import { parseUserAgent } from "../src/runtime/user-agent.ts"

it.each([
  ["Android Mobile", "mobile"],
  ["Mobile Android", "tablet"],
  ["Android Mobile Android", "tablet"],
  ["Android\nMobile", "tablet"],
  ["iPad Android Mobile", "tablet"],
  ["iPhone", "mobile"],
  ["Linux", "desktop"],
])("classifies %s as %s", (agent, device) => {
  expect(parseUserAgent(agent).device).toBe(device)
})

it("uses the last Android token even in a long mobile user agent", () => {
  const agent = `Mozilla/5.0 ${"Android ".repeat(1024)}Chrome/130 Mobile Safari/537.36`
  expect(parseUserAgent(agent)).toEqual({ browser: "Chrome", os: "Android", device: "mobile" })
})
