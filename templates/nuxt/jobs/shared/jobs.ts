import type { repositories, runs } from "../server/databases/default"

export type Repository = typeof repositories.$inferSelect
export type Run = typeof runs.$inferSelect & { log: LogLine[] }
export type RunSummary = Omit<Run, "log" | "report">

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

export type RunNotice =
  | { type: "step", runId: string, step: RunStep, status: Run["status"] }
  | { type: "log", runId: string, line: LogLine }

export function isRunNotice(body: unknown): body is RunNotice {
  return typeof body === "object" && body !== null && "runId" in body && "type" in body
}

export interface Digest {
  batch: string
  createdAt: string
  subject: string
  text: string
  to: string | null
  delivery: { driver: string, id: string } | { error: string } | { skipped: string }
}

export function isOwner(user: unknown): boolean {
  if (typeof user !== "object" || user === null) return false
  return import.meta.dev || ("role" in user && typeof user.role === "string" && user.role.split(",").includes("admin"))
}
