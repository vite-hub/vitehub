import { forgeGitAuthHeader, forgeGitCredentials } from "vite-hub/forge"
import { kv } from "vite-hub/kv"
import { runSandboxTask } from "vite-hub/sandbox/task"

import type { SandboxResult } from "#shared/jobs"

import { configuredForge } from "../../utils/forge"
import { log, readRun, saveRun, setStep } from "../../utils/runs"

// A failed check is a result, not an error. Do not clone and test the repository again.
export const retries = { limit: 0 }
export const timeout = "15 minutes"

export default async function checks(input: { runId: string, cloneUrl: string, ref?: string, forge: boolean }, signal: AbortSignal) {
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
    // These codes mean that the host has no Sandbox: no Docker in dev or on Node, no credentials on Vercel.
    const notConfigured = /NOT_CONFIGURED|UNAVAILABLE|MISSING|CREDENTIAL|DOCKER/i.test(code)
    run.sandbox = { status: notConfigured ? "not-configured" : "failed", code, message: error.message } satisfies SandboxResult
    await kv.set("sandbox:last", { ...run.sandbox, at: new Date().toISOString() })
    await log(run, "checks", `Sandbox ${run.sandbox.status}: ${error.message}`)
    await setStep(run, "checks", { status: notConfigured ? "skipped" : "failed", detail: notConfigured ? "Sandbox not configured. See Setup." : error.message })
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
