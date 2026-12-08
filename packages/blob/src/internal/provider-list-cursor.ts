const startCursor = "~vitehub:start~"

export function toProviderListCursor(cursor: string | null | undefined) {
  if (cursor === null || cursor === undefined || cursor === startCursor) return undefined
  return cursor.startsWith(startCursor + startCursor) ? cursor.slice(startCursor.length) : cursor
}

export function fromProviderListCursor(cursor: string | undefined): string | null {
  if (!cursor) return null
  return cursor.startsWith(startCursor) ? startCursor + cursor : cursor
}

export function unconsumedListCursor(cursor: string | null | undefined) {
  return cursor ?? startCursor
}
