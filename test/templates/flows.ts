import { dashboard } from "./flows/dashboard.ts"

export interface TemplateApp {
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  origin: string
}

export type Flow = "pending" | ((app: TemplateApp) => Promise<void>)

export const flows: Record<string, Record<string, Flow>> = {
  agent: {
    agent: "pending",
    blob: "pending",
    browser: "pending",
    channels: "pending",
    connections: "pending",
    gateways: "pending",
    presets: "pending",
    "rate-limit": "pending",
    shell: "pending",
    source: "pending",
    workspace: "pending",
  },
  dashboard,
  jobs: {
    email: "pending",
    forge: "pending",
    "markdown-template": "pending",
    queue: "pending",
    realtime: "pending",
    sandbox: "pending",
    schedule: "pending",
    workflow: "pending",
  },
}
