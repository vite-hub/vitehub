import { lookup } from "node:dns/promises"

import { privateAddressRange } from "./egress.ts"

/** This build reads DNS answers. */
export const resolvesHostNames = true

/**
 * Resolve a host name and return why it is not public, such as `"example.test resolves to 10.0.0.5, a private
 * address"`, or `undefined` when every address is public. A name that does not resolve returns `undefined`: the
 * caller cannot connect to it either.
 */
export async function privateHostAnswer(hostname: string): Promise<string | undefined> {
  const addresses = await lookup(hostname, { all: true, verbatim: true }).catch(() => [])
  for (const { address } of addresses) {
    const range = privateAddressRange(address)
    if (range) return `${hostname} resolves to ${address}, a ${range} address`
  }
  return undefined
}
