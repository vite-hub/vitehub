import { defineEventHandler, getRouterParam, HTTPError } from "h3"
import { kv } from "vite-hub/kv"

import type { Repository } from "#shared/jobs"

import { requireAdmin } from "../../../utils/admin"
import { createRun, startReview } from "../../../utils/runs"
import digest from "../../../workflows/review/04.digest"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [readError, repository] = await kv.get<Repository>(`repos:${getRouterParam(event, "id")}`)
  if (readError) throw readError
  if (!repository) throw new HTTPError({ status: 404, message: "Repository not found." })
  const run = await createRun(repository, "manual")
  try {
    await startReview(run.id)
  }
  catch (error) {
    await digest({ runId: run.id, failure: { step: "checkout", detail: error instanceof Error ? error.message : String(error) } })
    throw error
  }
  return run
})
