import { createPublicFetch } from "./internal/public-fetch.ts"

import type { PublicFetch } from "./internal/public-fetch.ts"

/**
 * `fetch` for URLs that a user or a web page supplies. It refuses schemes other than `http:` and `https:`, local
 * names such as `localhost`, and IP addresses outside the public internet, and it follows at most 10 redirects,
 * checking each one. It throws `RUNTIME_FETCH_BLOCKED` when it refuses a hop.
 *
 * This build runs on Cloudflare Workers, Vercel Edge, and other hosts without DNS access, so it checks only the
 * scheme and the host of each URL. On Node.js the package resolves to a build that also checks each resolved address.
 */
export const publicFetch: PublicFetch = createPublicFetch(({ body, cache, headers, method, signal, url }) =>
  fetch(url, { body, cache, headers, method, redirect: "manual", signal }))
