import { defineEventHandler } from "vite-hub/server"

declare const __USER_PLUGIN__: string | undefined

export default defineEventHandler(() => ({ plugin: typeof __USER_PLUGIN__ === "string" ? __USER_PLUGIN__ : null }))
