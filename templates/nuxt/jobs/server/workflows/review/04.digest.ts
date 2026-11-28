import renderDigest from "#vitehub/emails/digest"
import { email } from "vite-hub/email"
import { useServerEnv } from "vite-hub/env"
import { kv } from "vite-hub/kv"

import type { Digest } from "#shared/jobs"

import { readRun, saveRun, setStep } from "../../utils/runs"

// The last run of a nightly batch sends one digest for the whole batch.
export default async function digest(input: { runId: string }) {
  const run = await readRun(input.runId)
  const failed = run.sandbox?.status !== "ran" || run.checks.some(check => check.exitCode !== 0)
  run.status = failed ? "failed" : "passed"
  run.finishedAt = new Date().toISOString()
  if (!run.batch) {
    await setStep(run, "digest", { status: "skipped", detail: "Manual runs send no digest." })
    return { runId: run.id, status: run.status }
  }
  await setStep(run, "digest", { status: "running" })

  const [batchError, batch] = await kv.get<{ batch: string, runIds: string[] }>(`batches:${run.batch}`)
  if (batchError) throw batchError
  const runs = await Promise.all((batch?.runIds ?? [run.id]).map(id => id === run.id ? run : readRun(id)))
  if (runs.some(item => !item.finishedAt)) {
    await setStep(run, "digest", { status: "passed", detail: "Other runs of the batch are not done yet." })
    return { runId: run.id, status: run.status }
  }

  // Two runs can finish at the same time. Only the one that writes the claim first sends the digest.
  // Cloudflare KV cannot write a key only when it is absent, so there both can send.
  const [claimError, claimed] = await kv.setIfAbsent(`digest-claims:${run.batch}`, run.id)
  if (!claimError && !claimed) {
    await setStep(run, "digest", { status: "passed", detail: "Another run sent the digest." })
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
  const record: Digest = { batch: run.batch, createdAt: new Date().toISOString(), subject: message.subject, text: message.text, to: config.to, delivery: { skipped: "Set DIGEST_TO to send the digest." } }
  if (config.to) {
    const [error, sent] = await email.send({ from: config.from, to: config.to, subject: message.subject, html: message.html, text: message.text })
    record.delivery = error ? { error: error.message } : { driver: sent.driver, id: sent.id }
  }
  const [error] = await kv.set(`digests:${run.batch}`, record)
  if (error) throw error
  await saveRun(run)
  await setStep(run, "digest", { status: "error" in record.delivery ? "failed" : "passed", detail: "skipped" in record.delivery ? record.delivery.skipped : `Digest for ${runs.length} repositories.` })
  return { runId: run.id, status: run.status }
}
