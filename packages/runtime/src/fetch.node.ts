import { createPublicFetch } from "./internal/public-fetch.ts"
import { createNodeTransport } from "./internal/public-fetch-node.ts"

import type { PublicFetch } from "./internal/public-fetch.ts"

/**
 * `fetch` for URLs that a user or a web page supplies. It refuses schemes other than `http:` and `https:`, local
 * names such as `localhost`, and IP addresses outside the public internet, and it follows at most 10 redirects,
 * checking each one. It throws `RUNTIME_FETCH_BLOCKED` when it refuses a hop.
 *
 * On Node.js it also checks every address that DNS returns for a host and connects to the address that it checked.
 */
export const publicFetch: PublicFetch = createPublicFetch(createNodeTransport())
