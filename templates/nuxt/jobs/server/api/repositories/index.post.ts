import { defineEventHandler, HTTPError, readBody } from "h3"
import { kv } from "vite-hub/kv"

import type { Repository } from "#shared/jobs"

import { requireAdmin } from "../../utils/admin"
import { isGitHubSource } from "../../utils/forge"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const body = await readBody<{ source?: string, branch?: string }>(event)
  const source = body?.source?.trim().replace(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/, "$1") ?? ""
  if (!isGitHubSource(source) && !/^(?:https?|git|file):\/\/\S+$/.test(source)) {
    throw new HTTPError({ status: 400, message: "Use owner/name for GitHub, or a git URL." })
  }
  if (!isGitHubSource(source)) {
    const url = URL.parse(source)
    if (!url || url.username || url.password) throw new HTTPError({ status: 400, message: "Use a Git URL without credentials." })
  }
  const repository: Repository = {
    id: crypto.randomUUID().slice(0, 8),
    source,
    ...(body?.branch?.trim() ? { branch: body.branch.trim() } : {}),
    addedAt: new Date().toISOString(),
  }
  const [error] = await kv.set(`repos:${repository.id}`, repository)
  if (error) throw error
  return repository
})
