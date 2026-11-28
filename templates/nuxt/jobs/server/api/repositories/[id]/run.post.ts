import { defineEventHandler, getRouterParam, HTTPError } from "h3"
import { kv } from "vite-hub/kv"
import { startWorkflow } from "vite-hub/workflow"

import type { Repository } from "#shared/jobs"

import { requireAdmin } from "../../../utils/admin"
import { createRun } from "../../../utils/runs"

// "Run now" starts the workflow at once. The nightly Schedule goes through the review Queue.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [readError, repository] = await kv.get<Repository>(`repos:${getRouterParam(event, "id")}`)
  if (readError) throw readError
  if (!repository) throw new HTTPError({ status: 404, message: "Repository not found." })
  const run = await createRun(repository, "manual")
  const [error, workflowRun] = await startWorkflow("review", { runId: run.id })
  if (error) throw error
  await kv.set(`workflows:${run.id}`, workflowRun.id)
  return run
})
