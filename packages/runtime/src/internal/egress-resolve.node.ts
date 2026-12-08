import { lookup } from "node:dns/promises"

import { privateAddressRange } from "./egress.ts"

/** This build reads DNS answers. */
export const resolvesHostNames = true

/**
 * Resolve a host name and return why it is not public, such as `"example.test resolves to 10.0.0.5, a private
 * address"`, or `undefined` when every address is public. If the lookup fails or returns no addresses, return a
 * reason to block the host. A browser can resolve the name on a different network.
 */
export async function privateHostAnswer(hostname: string): Promise<string | undefined> {
  const addresses = await lookup(hostname, { all: true, verbatim: true }).catch(() => undefined)
  if (!addresses?.length) return `could not verify DNS answers for ${hostname}`
  for (const { address } of addresses) {
    const range = privateAddressRange(address)
    if (range) return `${hostname} resolves to ${address}, a ${range} address`
  }
  return undefined
}
