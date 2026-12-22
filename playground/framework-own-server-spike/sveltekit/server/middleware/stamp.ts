import { defineEventHandler } from "vite-hub/server"

// A Nitro middleware: its header and cookie must reach framework pages in dev and in production.
export default defineEventHandler((event) => {
  event.res.headers.set("x-nitro-middleware", "1")
  event.res.headers.append("set-cookie", "nitro_mw=1; Path=/")
})
