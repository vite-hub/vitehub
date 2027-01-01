import page from "#console-page"

import { useDatabase } from "vite-hub/database"

import { consoleEditorEmbedFrameAncestor } from "../../src/editor-embed.ts"
import { consoleHomeLink } from "../../src/home-link.ts"
import { consolePageHeaders, consolePageServes, renderConsolePage } from "../../src/page.ts"

export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (!consolePageServes(pathname)) return Response.json({ code: "NOT_FOUND", message: "Not found.", ok: false, status: 404 }, { status: 404 })
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { headers: { allow: "GET, HEAD" }, status: 405 })
    const frameAncestor = await consoleEditorEmbedFrameAncestor(request, useDatabase("default").db)
    return new Response(request.method === "HEAD" ? null : renderConsolePage(page, request, consoleHomeLink()), { headers: consolePageHeaders(frameAncestor) })
  },
}
