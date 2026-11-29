import { forgeArchive, repoRef, useForge } from "vite-hub/forge"
import { checkSandboxTask, runSandboxTask } from "vite-hub/sandbox/task"
import type { WorkflowStepContext } from "vite-hub/workflow"

import type { SandboxResult } from "#shared/jobs"

import { log, readRun, saveRun, setStep } from "../../utils/runs"

export const retries = { limit: 0 }
export const timeout = "15 minutes"

export default async function checks(input: { runId: string, cloneUrl: string, ref?: string, archive: boolean }, { signal }: WorkflowStepContext) {
  const run = await readRun(input.runId)
  await setStep(run, "checks", { status: "running" })

  const [unavailable] = await checkSandboxTask("review", { signal })
  if (unavailable) {
    const sandbox: SandboxResult = { status: "not-configured", code: typeof unavailable.data?.code === "string" ? unavailable.data.code : unavailable.code, message: unavailable.message }
    await saveRun(run, { sandbox })
    await log(run, "checks", `Sandbox not configured: ${sandbox.message}`)
    await setStep(run, "checks", { status: "skipped", detail: "Sandbox not configured. See Setup." })
    return { runId: run.id }
  }

  let source: { cloneUrl: string, ref?: string } | { archive: Uint8Array, commit: string } = { cloneUrl: input.cloneUrl, ref: input.ref }
  if (input.archive) {
    const [error, provider] = await useForge().provider({ repository: run.source })
    if (error) throw error
    if (!input.ref) throw new Error("No branch to archive.")
    const repo = repoRef(provider, run.source)
    const { sha } = await provider.commits.get({ forge: provider.forge, instance: provider.instance, repo, sha: encodeURIComponent(`heads/${input.ref}`) })
    const stream = await forgeArchive(provider, repo, { ref: sha, signal })
    const reader = stream.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let bytes = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 64 * 1024 * 1024) throw new Error("The source archive exceeds 64 MiB.")
        chunks.push(new Uint8Array(value))
      }
    }
    finally {
      await reader.cancel()
    }
    source = { archive: new Uint8Array(await new Blob(chunks).arrayBuffer()), commit: sha }
  }

  const [error, result] = await runSandboxTask("review", source, { signal })
  if (error) {
    const message = error.cause instanceof Error ? error.cause.message : error.message
    await saveRun(run, { sandbox: { status: "failed", code: typeof error.data?.code === "string" ? error.data.code : error.code, message } })
    await log(run, "checks", `Sandbox failed: ${message}`)
    await setStep(run, "checks", { status: "failed", detail: message })
    return { runId: run.id }
  }

  await saveRun(run, { sandbox: { status: "ran" }, commit: result.commit, checks: result.checks })
  await log(run, "checks", ...result.log)
  const failed = result.checks.filter(check => check.exitCode !== 0)
  await setStep(run, "checks", {
    status: failed.length ? "failed" : "passed",
    detail: result.checks.length ? `${result.checks.length - failed.length} of ${result.checks.length} checks passed.` : "No test or lint script.",
  })
  return { runId: run.id }
}
