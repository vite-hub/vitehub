import { agent } from "./flows/agent.ts"
import { cms } from "./flows/cms.ts"
import { dashboard } from "./flows/dashboard.ts"
import { jobs } from "./flows/jobs.ts"
import { starter } from "./flows/starter.ts"

export interface TemplateApp {
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  origin: string
}

export type Flow = "pending" | ((app: TemplateApp) => Promise<void>)

export const flows: Record<string, Record<string, Flow>> = {
  agent,
  cms,
  dashboard,
  jobs,
  starter,
}
