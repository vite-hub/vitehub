import { defineEventHandler, getRouterParam } from "h3"
import { blob } from "vite-hub/blob"

export default defineEventHandler(event => blob.serve(event.req, `avatars/${getRouterParam(event, "id")}`, { cacheControl: "public, max-age=31536000, immutable" }))
