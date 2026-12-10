import { get } from "node:http"
import { brotliDecompressSync, gunzipSync } from "node:zlib"

import { check, request } from "./smoke.mjs"

function wire(base, path, headers) {
  return new Promise((resolve, reject) => {
    get(new URL(path, base), { headers, signal: AbortSignal.timeout(30_000) }, async (response) => {
      try {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) })
      }
      catch (error) {
        reject(error)
      }
    }).on("error", reject)
  })
}

function decode({ body, headers }) {
  const encoding = headers["content-encoding"]
  if (encoding === "br") return brotliDecompressSync(body)
  if (encoding === "gzip") return gunzipSync(body)
  check(!encoding, `Unexpected Content-Encoding: ${encoding}`)
  return body
}

function checkVary(response, path) {
  check(response.headers.vary?.toLowerCase().split(",").some(name => name.trim() === "accept-encoding"), `${path} answered ${response.status} without Vary: Accept-Encoding`)
}

export function assetChecks(host) {
  switch (host) {
    case "node": return [["varies static assets by encoding, including on revalidation", async (base) => {
      const { text } = await request(base, "/", { headers: { accept: "text/html" } })
      const path = /<link[^>]+rel="stylesheet"[^>]+href="(\/assets\/[^" ]+\.css)"/.exec(text)?.[1]
      check(path, "GET / loads no stylesheet from /assets/")
      const identity = await wire(base, path)
      for (const encoding of [undefined, "br", "gzip"]) {
        const headers = encoding ? { "accept-encoding": encoding } : {}
        const response = encoding ? await wire(base, path, headers) : identity
        check(response.status === 200 && response.headers["content-encoding"] === encoding, `${path} did not serve ${encoding ?? "identity"}`)
        checkVary(response, path)
        check(decode(response).equals(identity.body) && identity.body.length > 0, `${path} did not decode to the original stylesheet`)
        check(response.headers.etag, `${path} has no ETag`)
        const cached = await wire(base, path, { ...headers, "if-none-match": response.headers.etag })
        check(cached.status === 304 && cached.body.length === 0, `${path} did not revalidate ${encoding ?? "identity"}`)
        checkVary(cached, path)
      }
    }]]
    case "cloudflare": return [["serves page tools and hosted Comments without double compression", async (base) => {
      const moved = await wire(base, "/page/current/page-tool.js")
      const location = moved.headers.location
      check(moved.status === 307 && location?.startsWith("/page/"), "Page Tools did not redirect to its hashed URL")
      for (const path of [location, "/hosted-comments/tools.js"]) {
        const identity = await wire(base, path, { "accept-encoding": "identity" })
        const response = await wire(base, path, { "accept-encoding": "br" })
        check(identity.status === 200 && response.status === 200 && identity.body.length > 0, `${path} did not serve a script`)
        check(decode(response).equals(decode(identity)), `${path} did not decode to the original script`)
      }
    }]]
    default: return []
  }
}
