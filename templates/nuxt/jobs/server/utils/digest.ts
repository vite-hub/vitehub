import renderDigest from "#vitehub/emails/digest"
import { and, eq, isNull, lt } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { email } from "vite-hub/email"
import { useServerEnv } from "vite-hub/env"
import { resolvePublicUrl } from "vite-hub/runtime"

import type { Digest, StepName } from "#shared/jobs"

import { batches, digests, runs } from "../databases/default"
import { readRun, saveRun, setStep } from "./runs"

export async function digest(input: { runId: string, failure?: { step: StepName, detail: string } }) {
  const run = await readRun(input.runId)
  const failed = Boolean(input.failure) || run.sandbox?.status !== "ran" || run.checks.some(check => check.exitCode !== 0)
  run.status = failed ? "failed" : "passed"
  await saveRun(run, { status: run.status, finishedAt: run.finishedAt ?? new Date().toISOString() })
  if (input.failure) {
    for (const step of run.steps) {
      if (step.name !== input.failure.step && step.name !== "digest" && step.status === "pending") step.status = "skipped"
    }
    await setStep(run, input.failure.step, { status: "failed", detail: input.failure.detail })
  }
  if (!run.batch) {
    await setStep(run, "digest", { status: "skipped", detail: "Manual runs send no digest." })
    return { runId: run.id, status: run.status }
  }
  await setStep(run, "digest", { status: "running" })

  const { db } = useDatabase()
  const [batch] = await db.select().from(batches).where(eq(batches.id, run.batch))
  if (!batch) throw new Error(`Batch ${run.batch} does not exist.`)
  const batchRuns = await db.select().from(runs).where(eq(runs.batch, run.batch))
  if (batchRuns.length < batch.total || batchRuns.some(item => !item.finishedAt)) {
    await setStep(run, "digest", { status: "passed", detail: "Other runs of the batch are not done yet." })
    return { runId: run.id, status: run.status }
  }

  const now = Date.now()
  const [claimed] = await db.insert(digests).values({ batch: run.batch, claimedAt: now })
    .onConflictDoUpdate({ target: digests.batch, set: { claimedAt: now }, setWhere: and(isNull(digests.createdAt), lt(digests.claimedAt, now - 30_000)) })
    .returning()
  if (!claimed) {
    const [existing] = await db.select().from(digests).where(eq(digests.batch, run.batch))
    if (!existing?.createdAt) throw new Error(`Digest delivery for ${run.batch} is in progress.`)
    await setStep(run, "digest", { status: "passed", detail: "Digest already recorded." })
    return { runId: run.id, status: run.status }
  }

  const config = useServerEnv().digest
  const message = await renderDigest({
    batch: run.batch,
    total: batchRuns.length,
    failed: batchRuns.filter(item => item.status === "failed").length,
    rows: batchRuns.map(item => `- **${item.source}**${item.branch ? ` on \`${item.branch}\`` : ""}: ${item.status}${item.commit ? ` at \`${item.commit.slice(0, 7)}\`` : ""}`).join("\n"),
    url: resolvePublicUrl() ?? "",
  })
  let delivery: Digest["delivery"] = { skipped: config.to ? "Set RESEND_API_KEY to send the digest." : "Set DIGEST_TO to send the digest." }
  if (config.to && email.canSend) {
    const [error, sent] = await email.send({ from: config.from, to: config.to, subject: message.subject, html: message.html, text: message.text, idempotencyKey: `jobs-digest-${run.batch}` })
    if (error) throw error
    delivery = { driver: sent.driver, id: sent.id }
  }
  await db.update(digests).set({ createdAt: new Date().toISOString(), subject: message.subject, text: message.text, to: config.to ?? null, delivery }).where(eq(digests.batch, run.batch))
  await setStep(run, "digest", { status: "passed", detail: "skipped" in delivery ? delivery.skipped : `Digest for ${batchRuns.length} repositories.` })
  return { runId: run.id, status: run.status }
}
