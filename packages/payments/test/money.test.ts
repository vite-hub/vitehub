import { describe, expect, it } from "vitest"

import { formatAmount } from "../src/money.ts"

describe("formatAmount", () => {
  it("keeps the units of a custom provider", () => {
    expect(formatAmount(500, "ugx", "bank")).toBe("UGX 500 (provider units)")
  })

  it.each([
    [1045, "huf", "HUF 10.45"],
    [500, "isk", "ISK 5.00"],
    [500, "ugx", "UGX 5.00"],
    [1990, "jpy", "¥1,990"],
    [1990, "kwd", "KWD 1.990"],
    [1990, "eur", "€19.90"],
  ])("reads %i %s in Stripe's decimals as %s", (amount, currency, price) => {
    expect(formatAmount(amount, currency)).toBe(price)
  })
})
