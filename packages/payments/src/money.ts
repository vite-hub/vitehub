const zeroDecimal = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"])
const threeDecimal = new Set(["BHD", "JOD", "KWD", "OMR", "TND"])

function stripeDigits(code: string): number {
  return zeroDecimal.has(code) ? 0 : threeDecimal.has(code) ? 3 : 2
}

/**
 * A Stripe `amount` as a price, such as 1990 EUR as `€19.90`, 1990 JPY as `¥1,990`, 500 ISK as `ISK 5.00`, and 1990 KWD
 * as `KWD 1.990`. The decimals are Stripe's, not the ISO 4217 ones that Intl uses: https://docs.stripe.com/currencies.
 * ISK and UGX take two decimals there, as every currency that is not listed does. That page no longer lists the
 * three-decimal currencies, so they come from Stripe's own commerce plugins.
 */
export function formatAmount(amount: number, currency: string, provider = "stripe", formats?: Map<string, Intl.NumberFormat>): string {
  const code = currency.toUpperCase()
  if (provider !== "stripe") return `${code} ${amount} (provider units)`
  const digits = stripeDigits(code)
  let format = formats?.get(code)
  if (!format) {
    format = new Intl.NumberFormat("en", { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits })
    formats?.set(code, format)
  }
  return format.format(amount / 10 ** digits)
}
