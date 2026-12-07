import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow({
  async run(event, step) {
    const { payload } = event
    return await step.do("greet", async () => {
      if (payload.marker && payload.callbackUrl) {
        const response = await fetch(payload.callbackUrl, {
          body: JSON.stringify({ marker: payload.marker, stage: "done" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        })
        if (!response.ok) throw new Error(`Marker callback failed with ${response.status}.`)
      }
      return { email: payload.email || "ava@example.com", marker: payload.marker, ok: true }
    })
  },
})
