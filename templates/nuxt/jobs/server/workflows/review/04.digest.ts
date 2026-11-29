import renderDigest from "#vitehub/emails/digest"
import { email } from "vite-hub/email"
import { useServerEnv } from "vite-hub/env"
import { kv } from "vite-hub/kv"

import type { Digest, StepName } from "#shared/jobs"

import { readRun, setStep } from "../../utils/runs"

export const retries = { limit: 3, delay: "40 seconds", backoff: "constant" } as const
export const timeout = "25 seconds"

export default async function digest(input: { runId: string, failure?: { step: StepName, detail: string } }) {
  const run = await readRun(input.runId)
  const failed = Boolean(input.failure) || run.sandbox?.status !== "ran" || run.checks.some(check => check.exitCode !== 0)
  run.status = failed ? "failed" : "passed"
  run.finishedAt ??= new Date().toISOString()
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

  const [batchError, batch] = await kv.get<{ batch: string, runIds: string[] }>(`batches:${run.batch}`)
  if (batchError) throw batchError
  if (!batch?.runIds.includes(run.id)) throw new Error(`Run ${run.id} has no batch membership.`)
  const runs = await Promise.all(batch.runIds.map(id => id === run.id ? run : readRun(id)))
  if (runs.some(item => !item.finishedAt)) {
    await setStep(run, "digest", { status: "passed", detail: "Other runs of the batch are not done yet." })
    return { runId: run.id, status: run.status }
  }

  const recordKey = `digests:${run.batch}`
  const [readError, delivered] = await kv.get<Digest>(recordKey)
  if (readError) throw readError
  if (delivered) {
    await setStep(run, "digest", { status: "passed", detail: "Digest already recorded." })
    return { runId: run.id, status: run.status }
  }

  const config = useServerEnv().digest
  const data = {
    batch: run.batch,
    total: runs.length,
    failed: runs.filter(item => item.status === "failed").length,
    rows: runs.map(item => `- **${item.source}**: ${item.status}${item.commit ? ` at \`${item.commit.slice(0, 7)}\`` : ""}`).join("\n"),
    url: "/",
  }
  const message = await renderDigest(data)
  const [claimError, claimed] = await kv.setIfAbsent(`digest-claims:${run.batch}`, run.id, { ttl: 30 })
  if (claimError) throw claimError
  if (!claimed) throw new Error(`Digest delivery for ${run.batch} is in progress.`)
  const [confirmError, confirmed] = await kv.get<Digest>(recordKey)
  if (confirmError) throw confirmError
  if (confirmed) {
    await setStep(run, "digest", { status: "passed", detail: "Digest already recorded." })
    return { runId: run.id, status: run.status }
  }
  const record: Digest = { batch: run.batch, createdAt: new Date().toISOString(), subject: message.subject, text: message.text, to: config.to, delivery: { skipped: "Set DIGEST_TO to send the digest." } }
  if (config.to) {
    const [error, sent] = await email.send({ from: config.from, to: config.to, subject: message.subject, html: message.html, text: message.text, idempotencyKey: `jobs-digest-${run.batch}` })
    if (error) throw error
    record.delivery = { driver: sent.driver, id: sent.id }
  }
  const [error] = await kv.set(recordKey, record)
  if (error) throw error
  await setStep(run, "digest", { status: "passed", detail: "skipped" in record.delivery ? record.delivery.skipped : `Digest for ${runs.length} repositories.` })
  return { runId: run.id, status: run.status }
}
