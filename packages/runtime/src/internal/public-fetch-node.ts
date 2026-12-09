/*
 * Owns the Node.js transport of `publicFetch()`. The undici socket connects to the address that the guarded lookup
 * returned, so a DNS answer that changes between the check and the connection cannot reach a private address.
 * Node.js skips the lookup for an IP literal; the URL check in `createPublicFetch()` covers those.
 * Callers can pass their own `lookup` and `addressRange`, so tests run without real DNS.
 */
import { lookup as dnsLookup } from "node:dns"

import { Agent, fetch as undiciFetch } from "undici"

import { privateAddressRange } from "./egress.ts"
import { blockedFetch, isBlockedFetch } from "./public-fetch.ts"

import type { LookupAddress, LookupAllOptions, LookupOptions } from "node:dns"
import type { PublicFetchTransport } from "./public-fetch.ts"

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
type LookupAll = (hostname: string, options: LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void

export interface NodeTransportOptions {
  addressRange?: (address: string) => string | undefined
  lookup?: LookupAll
}

const nullBodyStatuses = new Set([101, 204, 205, 304])

export function createNodeTransport({ addressRange = privateAddressRange, lookup = dnsLookup }: NodeTransportOptions = {}): PublicFetchTransport {
  function publicLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, [])
      for (const { address } of addresses) {
        const range = addressRange(address)
        if (range) return callback(blockedFetch(hostname, `${hostname} resolves to ${address}, a ${range} address`), [])
      }
      if (options.all) return callback(null, addresses)
      const [first] = addresses
      if (!first) return callback(Object.assign(new Error(`${hostname} has no address.`), { code: "ENOTFOUND" }), [])
      callback(null, first.address, first.family)
    })
  }

  let agent: Agent | undefined
  return async ({ body, cache, headers, method, signal, url }) => {
    agent ??= new Agent({ connect: { lookup: publicLookup } })
    try {
      const response = await undiciFetch(url, { body, cache, dispatcher: agent, headers: Array.from(headers), method, redirect: "manual", signal })
      return new Response(nullBodyStatuses.has(response.status) ? null : response.body, {
        headers: Array.from(response.headers),
        status: response.status,
        statusText: response.statusText,
      })
    }
    catch (error) {
      const cause = error instanceof Error ? error.cause : undefined
      throw isBlockedFetch(cause) ? cause : error
    }
  }
}
