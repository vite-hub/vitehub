export interface Repository {
  id: string
  source: string
  branch?: string
  addedAt: string
}

export const stepNames = ["checkout", "checks", "report", "digest"] as const
export type StepName = typeof stepNames[number]
export type StepStatus = "pending" | "running" | "passed" | "failed" | "skipped"

export interface RunStep {
  name: StepName
  status: StepStatus
  detail?: string
  startedAt?: string
  finishedAt?: string
}

export interface LogLine {
  at: string
  step: StepName
  text: string
}

export interface Check {
  name: string
  command: string
  exitCode: number
  durationMs: number
}

export type SandboxResult =
  | { status: "ran" }
  | { status: "not-configured" | "failed", code?: string, message: string }

export interface Run {
  id: string
  repositoryId: string
  source: string
  branch?: string
  trigger: "schedule" | "manual"
  batch?: string
  status: "queued" | "running" | "passed" | "failed"
  createdAt: string
  finishedAt?: string
  commit?: string
  steps: RunStep[]
  log: LogLine[]
  checks: Check[]
  sandbox?: SandboxResult
  forge?: { status: "posted" | "skipped", detail: string }
  report?: string
}

export type RunNotice =
  | { type: "step", runId: string, step: RunStep, status: Run["status"] }
  | { type: "log", runId: string, line: LogLine }

export interface Digest {
  batch: string
  createdAt: string
  subject: string
  text: string
  to?: string
  delivery: { driver: string, id: string } | { error: string } | { skipped: string }
}
