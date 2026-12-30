import { normalizeWorkspacePath } from "./path.ts"

import type { WorkspaceSearchHit, WorkspaceSearchQuery } from "./types.ts"

export function createSearchRegExp(query: WorkspaceSearchQuery): RegExp {
  const source = query.regex ? query.pattern : escapeRegExp(query.pattern)
  return new RegExp(source, query.caseSensitive ? "g" : "gi")
}

export function searchText(path: string, content: string, query: WorkspaceSearchQuery, seenHits?: Set<string>, expression = createSearchRegExp(query)): WorkspaceSearchHit[] {
  const result: WorkspaceSearchHit[] = []
  const limit = query.limit ?? 100

  let start = 0
  for (let index = 0; start <= content.length && result.length < limit; index++) {
    const newline = content.indexOf("\n", start)
    const end = newline === -1 ? content.length : newline
    const line = content.slice(start, newline !== -1 && content[end - 1] === "\r" ? end - 1 : end)
    expression.lastIndex = 0
    let match = expression.exec(line)
    while (match && result.length < limit) {
      const hit = {
        path: normalizeWorkspacePath(path),
        line: index + 1,
        column: match.index + 1,
        text: line,
      }
      if (seenHits) {
        const key = JSON.stringify([hit.path, hit.line, hit.column, hit.text])
        if (!seenHits.has(key)) {
          seenHits.add(key)
          result.push(hit)
        }
      }
      else {
        result.push(hit)
      }
      if (!expression.global) break
      if (match[0] === "") expression.lastIndex += 1
      match = expression.exec(line)
    }
    if (newline === -1) break
    start = newline + 1
  }

  return result
}

function escapeRegExp(input: string) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
