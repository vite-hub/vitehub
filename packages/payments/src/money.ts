/** An amount in the smallest unit of its currency, such as 1990 EUR as `€19.90`, 1990 JPY as `¥1,990`, and 1990 KWD as `KWD 1.990`. */
export function formatAmount(amount: number, currency: string): string {
  const format = new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() })
  return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2))
}
