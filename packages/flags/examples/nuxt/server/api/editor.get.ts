import { defineEventHandler } from "vite-hub/server"

export default defineEventHandler(async event => ({ newEditor: (await useFlags(event)).newEditor }))
