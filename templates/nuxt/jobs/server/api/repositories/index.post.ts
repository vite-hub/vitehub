import { defineEventHandler, HTTPError, readValidatedBody } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import { repositories } from "../../databases/default"

export default defineEventHandler(async (event) => {
  const { source, branch } = await readValidatedBody(event, (body: unknown) => {
    if (typeof body !== "object" || body === null) throw new HTTPError({ status: 400, message: "Send { source, branch }." })
    const source = "source" in body && typeof body.source === "string" ? body.source.trim().replace(/^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/, "$1") : ""
    const branch = "branch" in body && typeof body.branch === "string" ? body.branch.trim() : ""
    if (!/^[a-z\d-]+\/(?!\.\.?$)[\w.-]+$/i.test(source)) throw new HTTPError({ status: 400, message: "Use owner/name or https://github.com/owner/name." })
    if (branch && !/^(?![-/.])(?!.*\.\.)[\w./-]+$/.test(branch)) throw new HTTPError({ status: 400, message: "Use a valid branch name." })
    return { source, branch }
  })
  const { db } = useDatabase()
  const [repository] = await db.insert(repositories)
    .values({ id: crypto.randomUUID().slice(0, 8), source, branch, addedAt: new Date().toISOString() })
    .onConflictDoNothing()
    .returning()
  if (!repository) throw new HTTPError({ status: 409, message: `Jobs already watches ${source}${branch ? ` on ${branch}` : ""}.` })
  return repository
})
