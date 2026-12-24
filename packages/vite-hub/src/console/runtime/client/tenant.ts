/*
 * The tenant that the editor picked in each document editor section. Document actions and the definitions request send
 * it, so they read and write the content of that tenant. Without a pick they run in the tenant of the request.
 */
import { reactive } from "vue"

const picked = reactive(new Map<string, string>())

/** The tenant picked in a document editor section, if any. */
export function consoleTenant(section: string): string | undefined {
  return picked.get(section)
}

/** Picks the tenant of a document editor section. `undefined` goes back to the tenant of the request. */
export function pickConsoleTenant(section: string, tenant: string | undefined): void {
  if (tenant === undefined) picked.delete(section)
  else picked.set(section, tenant)
}
