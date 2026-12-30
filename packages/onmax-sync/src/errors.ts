const errors = {
  DOCUMENT_ACTOR_BEHIND: [Error, "Missing edits from this actor. Apply the updates that fill the gap before editing, or use a new actor."],
  DOCUMENT_ACTOR_INVALID: [TypeError, "Expected a non-empty actor. Pass createDocument() a string that no other writer uses."],
  DOCUMENT_CLOCK_EXHAUSTED: [RangeError, "Document clock exhausted. Copy text() into a new document to keep editing."],
  DOCUMENT_DELETE_RANGE: [RangeError, "Invalid delete range. Pass a whole offset and length that end within text().length."],
  DOCUMENT_EDIT_CONFLICT: [TypeError, "Conflicting document edit. Two writers share an actor, so give each writer its own."],
  DOCUMENT_EDIT_INVALID: [TypeError, "Invalid document edit. It contradicts earlier edits, so sync again from the sender's encode()."],
  DOCUMENT_INSERT_OFFSET: [RangeError, "Invalid insert offset. Pass a whole number from 0 to text().length."],
  DOCUMENT_TEXT_INVALID: [TypeError, "Expected text. Pass insert() a string."],
  DOCUMENT_UNDO_TARGET: [TypeError, "Missing undo target. This is a bug in @onmax/sync, so report the updates that led to it."],
  DOCUMENT_UPDATE_INVALID: [TypeError, "Invalid document update. Pass the unchanged bytes from encode() or onUpdate()."],
  DOCUMENT_VECTOR_INVALID: [TypeError, "Invalid state vector. Pass the value from the other document's stateVector()."],
} as const

export function raise(code: keyof typeof errors): never {
  const [Kind, message] = errors[code]
  throw Object.assign(new Kind(message), { code })
}
