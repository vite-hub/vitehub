import "./style.css"

import * as v from "valibot"

const healthSchema = v.object({ ok: v.boolean() })
const visitsSchema = v.object({ count: v.number() })

const healthEl = document.querySelector("#health")
const visitsEl = document.querySelector("#visits")
const incrementButton = document.querySelector<HTMLButtonElement>("#increment")

async function loadStatus() {
  const [healthResponse, visitsResponse] = await Promise.all([
    fetch("/api/health"),
    fetch("/api/visits"),
  ])
  if (healthResponse.ok && healthEl) {
    const raw: unknown = await healthResponse.json()
    const parsed = v.safeParse(healthSchema, raw)
    healthEl.textContent = parsed.success && parsed.output.ok ? "Ready" : "Error"
  }
  if (visitsResponse.ok && visitsEl) {
    const raw: unknown = await visitsResponse.json()
    const parsed = v.safeParse(visitsSchema, raw)
    if (parsed.success) visitsEl.textContent = String(parsed.output.count)
  }
}

incrementButton?.addEventListener("click", async () => {
  incrementButton.disabled = true
  try {
    const response = await fetch("/api/visits", {
      body: JSON.stringify({ step: 1 }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
    if (response.ok && visitsEl) {
      const raw: unknown = await response.json()
      const parsed = v.safeParse(visitsSchema, raw)
      if (parsed.success) visitsEl.textContent = String(parsed.output.count)
    }
  }
  finally {
    incrementButton.disabled = false
  }
})

void loadStatus()
