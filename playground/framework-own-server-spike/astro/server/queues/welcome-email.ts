import { defineQueue } from "vite-hub/queue"

export default defineQueue<{ email: string }>({
  run: async ({ payload, id }) => {
    console.log(`Processing welcome job ${id} for ${payload.email}`)
  },
})
