import { defineEventHandler, redirect } from "vite-hub/server"

export default defineEventHandler(() => {
  const consolePath = import.meta.dev ? "_vitehub/console/content" : "_vitehub/content"
  return redirect(useRuntimeConfig().app.baseURL + consolePath, 302)
})
