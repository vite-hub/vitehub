import { checkForge, repoRef, useForge } from "vite-hub/forge"
import { resolvePublicUrl } from "vite-hub/runtime"

import { log, readRun, saveRun, setStep } from "../../utils/runs"
import renderReport from "./report.template.md"

export default async function report(input: { runId: string }) {
  const run = await readRun(input.runId)
  await setStep(run, "report", { status: "running" })
  const failed = run.checks.filter(check => check.exitCode !== 0)
  const passed = run.sandbox?.status === "ran" && failed.length === 0
  const publicUrl = resolvePublicUrl()
  const url = publicUrl ? new URL(`/runs/${run.id}`, publicUrl).href : undefined

  const report = await renderReport({
    source: run.source,
    ran: run.sandbox?.status === "ran",
    commit: run.commit ?? "unknown",
    summary: failed.length ? `${failed.length} of ${run.checks.length} checks failed.` : run.checks.length ? "all checks passed." : "the repository has no test or lint script.",
    checks: run.checks.length
      ? ["| Check | Command | Result | Time |", "| --- | --- | --- | --- |", ...run.checks.map(check => `| ${check.name} | \`${check.command}\` | ${check.exitCode === 0 ? "passed" : `exit ${check.exitCode}`} | ${(check.durationMs / 1000).toFixed(1)} s |`)].join("\n")
      : "",
    sandbox: run.sandbox && run.sandbox.status !== "ran" ? run.sandbox.message : "unknown",
    url: url ?? "",
  })

  const [unconfigured] = await checkForge()
  let result: { status: "posted" | "skipped", detail: string } = { status: "skipped", detail: unconfigured ? "No forge key." : "No commit to report on." }
  if (!unconfigured && run.commit) {
    try {
      const [error, provider] = await useForge().provider({ repository: run.source })
      if (error) throw error
      await provider.checks.report(repoRef(provider, run.source), run.commit, {
        name: "jobs/nightly-review",
        state: passed ? "success" : "failure",
        description: passed ? "All checks passed." : "The nightly review found problems.",
        url,
      })
      result = { status: "posted", detail: `Commit status on ${run.commit.slice(0, 7)}.` }
    }
    catch (error) {
      await log(run, "report", `Commit status failed: ${error instanceof Error ? error.message : String(error)}`)
      result = { status: "skipped", detail: "Could not post a commit status. Check Forge permissions." }
    }
  }
  await saveRun(run, { report, forge: result })
  await setStep(run, "report", { status: "passed", detail: result.detail })
  return { runId: run.id }
}
