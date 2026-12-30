/** The credential record of a Connection that was forgotten while an earlier request could still answer. */
import { tokenKey } from "./runtime-helpers.ts"

import type { ConnectionStore } from "../store.ts"

export const FORGOTTEN = { forgotten: true }

export function isForgotten(secret: { value: string } | undefined): boolean {
  return secret?.value === JSON.stringify(FORGOTTEN)
}

export async function wasForgotten({ secrets }: ConnectionStore, name: string, previous?: string | null): Promise<boolean> {
  const current = await secrets.read(tokenKey(name)).catch(() => undefined)
  return current?.revision !== previous && isForgotten(current)
}
