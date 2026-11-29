import { forgeArchive, repoRef } from "vite-hub/forge"
import { kv } from "vite-hub/kv"
import { runSandboxTask } from "vite-hub/sandbox/task"
import type { WorkflowStepContext } from "vite-hub/workflow"

import type { SandboxResult } from "#shared/jobs"

import { configuredForge } from "../../utils/forge"
import { log, readRun, saveRun, setStep } from "../../utils/runs"

export const retries = { limit: 0 }
export const timeout = "15 minutes"

export default async function checks(input: { runId: string, cloneUrl: string, ref?: string, archive: boolean }, { signal }: WorkflowStepContext) {
  const run = await readRun(input.runId)
  await setStep(run, "checks", { status: "running" })

  let source: { cloneUrl: string, ref?: string } | { archive: Uint8Array, commit: string } = { cloneUrl: input.cloneUrl, ref: input.ref }
  if (input.archive) {
    const forge = configuredForge()!
    const [error, provider] = await forge.provider({ repository: run.source })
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
    const code = typeof error.data?.code === "string" ? error.data.code : error.code
    const message = error.cause instanceof Error ? error.cause.message : error.message
    const hostHasNoSandbox = /NOT_CONFIGURED|UNAVAILABLE|MISSING|CREDENTIAL|DOCKER/i.test(code) || /\bSANDBOX_\w*(?:NOT_CONFIGURED|UNAVAILABLE|MISSING|CREDENTIAL)\b/.test(message)
    run.sandbox = { status: hostHasNoSandbox ? "not-configured" : "failed", code, message } satisfies SandboxResult
    const [writeError] = await kv.set("sandbox:last", { ...run.sandbox, at: new Date().toISOString() })
    if (writeError) throw writeError
    await log(run, "checks", `Sandbox ${run.sandbox.status}: ${message}`)
    await setStep(run, "checks", { status: hostHasNoSandbox ? "skipped" : "failed", detail: hostHasNoSandbox ? "Sandbox not configured. See Setup." : message })
    return { runId: run.id }
  }

  run.sandbox = { status: "ran" }
  const [writeError] = await kv.set("sandbox:last", { ...run.sandbox, at: new Date().toISOString() })
  if (writeError) throw writeError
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
