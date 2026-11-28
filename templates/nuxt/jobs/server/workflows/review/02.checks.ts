import { forgeGitAuthHeader, forgeGitCredentials } from "vite-hub/forge"
import { kv } from "vite-hub/kv"
import { runSandboxTask } from "vite-hub/sandbox/task"
import type { WorkflowStepContext } from "vite-hub/workflow"

import type { SandboxResult } from "#shared/jobs"

import { configuredForge } from "../../utils/forge"
import { log, readRun, saveRun, setStep } from "../../utils/runs"

export const retries = { limit: 0 }
export const timeout = "15 minutes"

export default async function checks(input: { runId: string, cloneUrl: string, ref?: string, forge: boolean }, { signal }: WorkflowStepContext) {
  const run = await readRun(input.runId)
  await setStep(run, "checks", { status: "running" })

  let auth: { key: string, value: string } | undefined
  if (input.forge) {
    const forge = configuredForge()!
    const [error, token] = await forge.token({ repository: run.source })
    if (error) throw error
    auth = forgeGitAuthHeader(forgeGitCredentials({ forge: "github", baseUrl: forge.baseUrl, token: token.token, repository: run.source }))
  }

  const [error, result] = await runSandboxTask("review", { cloneUrl: input.cloneUrl, ref: input.ref, auth }, { signal })
  if (error) {
    const code = typeof error.data?.code === "string" ? error.data.code : error.code
    const message = error.cause instanceof Error ? error.cause.message : error.message
    const hostHasNoSandbox = /NOT_CONFIGURED|UNAVAILABLE|MISSING|CREDENTIAL|DOCKER/i.test(code) || /\bSANDBOX_\w*(?:NOT_CONFIGURED|UNAVAILABLE|MISSING|CREDENTIAL)\b/.test(message)
    run.sandbox = { status: hostHasNoSandbox ? "not-configured" : "failed", code, message } satisfies SandboxResult
    await kv.set("sandbox:last", { ...run.sandbox, at: new Date().toISOString() })
    await log(run, "checks", `Sandbox ${run.sandbox.status}: ${message}`)
    await setStep(run, "checks", { status: hostHasNoSandbox ? "skipped" : "failed", detail: hostHasNoSandbox ? "Sandbox not configured. See Setup." : message })
    return { runId: run.id }
  }

  run.sandbox = { status: "ran" }
  await kv.set("sandbox:last", { ...run.sandbox, at: new Date().toISOString() })
  run.commit = result.commit
  run.checks = result.checks
  await saveRun(run)
  await log(run, "checks", ...result.log)
  const failed = result.checks.filter(check => check.exitCode !== 0)
  await setStep(run, "checks", {
    status: failed.length ? "failed" : "passed",
    detail: result.checks.length ? `${result.checks.length - failed.length} of ${result.checks.length} checks passed.` : "No test or lint script.",
  })
  return { runId: run.id }
}
