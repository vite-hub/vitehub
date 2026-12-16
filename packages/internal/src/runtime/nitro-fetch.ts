import { isRecord } from "../object.ts"

/** Nitro can capture app.fetch before async plugins finish. The captured function still calls h3.fetch. */
export function nitroFetchOwner(app: Record<string, unknown>): Record<string | symbol, unknown> {
  const { h3 } = app
  return isRecord(h3) && h3.fetch instanceof Function ? h3 : app
}
