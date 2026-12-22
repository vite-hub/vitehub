import { label } from "~shared/label"
import { defineEventHandler } from "vite-hub/server"

declare const __APP_LABEL__: string

// Proves that Nitro builds `server/api` with the user's alias, `define` and mode, in dev and in the build.
export default defineEventHandler(() => ({ alias: label, define: __APP_LABEL__, mode: import.meta.env.MODE, envFile: import.meta.env.VITE_STAGE ?? null }))
