import { consoleEditorEmbedQuery, isConsoleEditorEmbedPath, normalizeConsoleProjectUrl } from "@vite-hub/runtime/internal/console"
import { and, eq } from "drizzle-orm"

import { privateHttpProjectUrl } from "./project-url.ts"
import { consoleProjects, projectNotInTrash } from "./project-table.ts"

import type { ConsoleDatabase } from "./projects.ts"

/**
 * The one Console page that a site may frame: the document editor embed, `GET /open?project=<app URL>&path=<document path>&embed=editor`.
 * The page of a pill window shows it.
 *
 * Invariants:
 * - Only the origin of a registered project URL may frame it. Every other page of the Console keeps
 *   `frame-ancestors 'none'`, and so does this one when no project has the URL.
 * - The query has `project`, `path`, and `embed` only, once each, and `path` is a document editor path
 *   (`isConsoleEditorEmbedPath`). A link to another section, a site sign-in, or another app id cannot be framed.
 * - The framing site is the project's own site. The embed shows only the document editor of that project, with no rail
 *   and no navigation, and only to a person whose team has the project: the Console checks the team session in the frame,
 *   as in any tab.
 * - The site cannot script the frame, because the frame is cross-origin. It can read only the three messages of the
 *   embed (`readConsoleEmbedMessage`), which hold no document data.
 *
 * This module does not sign anyone in. A frame without a session cannot sign in, so the embed tells its parent and the
 * parent opens the Console in a tab.
 */
export async function consoleEditorEmbedFrameAncestor(request: Request, db: ConsoleDatabase): Promise<string | undefined> {
  const url = new URL(request.url)
  if (url.pathname !== "/open" || url.searchParams.get(consoleEditorEmbedQuery.name) !== consoleEditorEmbedQuery.value) return undefined
  const keys = [...url.searchParams.keys()].sort()
  if (keys.join("&") !== [consoleEditorEmbedQuery.name, "path", "project"].sort().join("&")) return undefined
  if (!isConsoleEditorEmbedPath(url.searchParams.get("path") ?? "")) return undefined
  const project = url.searchParams.get("project") ?? ""
  const registered = normalizeConsoleProjectUrl(project) ?? privateHttpProjectUrl(project)
  if (!registered) return undefined
  const [row] = await db.select({ id: consoleProjects.id }).from(consoleProjects).where(and(eq(consoleProjects.url, registered), projectNotInTrash)).limit(1)
  return row ? new URL(registered).origin : undefined
}
