import { compressedJsonResponse } from "../../src/compress.ts"

export default {
  async fetch(request: Request): Promise<Response> {
    const response = await compressedJsonResponse(request, 200, { body: "sync ".repeat(500) }, { "content-type": "application/json" })
    const headers = new Headers(response.headers)
    headers.set("x-content-type-options", "nosniff")
    return new Response(response.body, { status: response.status, headers })
  },
}
