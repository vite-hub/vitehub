import { publicFetch } from "@vite-hub/runtime/fetch"

/**
 * The fetch that the Console server uses to reach MCP and OAuth servers. It is `publicFetch`, which checks every
 * redirect hop and every resolved address, so a redirect to a private address fails too. With `allowPrivate`, it is the
 * global fetch.
 */
export function consoleOutboundFetch(allowPrivate: boolean): typeof fetch {
  return allowPrivate ? fetch : publicFetch
}
