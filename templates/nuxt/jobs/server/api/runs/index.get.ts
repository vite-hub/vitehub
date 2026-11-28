import { defineEventHandler, getQuery } from "h3"
import { kv } from "vite-hub/kv"

import type { Run } from "#shared/jobs"

import { requireAdmin } from "../../utils/admin"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const { repository } = getQuery(event)
  const [listError, page] = await kv.list({ prefix: "runs:" })
  if (listError) throw listError
  const [error, runs] = await kv.getMany<Run>(page.keys.sort().reverse().slice(0, 50))
  if (error) throw error
  return runs
    .filter((run): run is Run => run !== null && (!repository || run.repositoryId === repository))
    .map(({ log: _log, report: _report, ...run }) => run)
})
