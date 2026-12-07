import { defineQueue } from "vite-hub/queue"

export default defineQueue<{ userId: number }>({
  run: async ({ payload }) => {
    console.info(`Send the second welcome email to user ${payload.userId}.`)
  },
})
