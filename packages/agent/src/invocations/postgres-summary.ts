/**
 * The journal stores JSON.stringify output. Keep Unicode escapes as text in
 * the index so JSONB never decodes a null byte or a lone surrogate. Mark
 * literal backslashes first so a literal escape stays distinct. Apply the
 * same projection to lookup values and leave the stored summary unchanged.
 */
export function postgresJournalJson(expression: string) {
  return `replace(replace(${expression}, chr(92) || chr(92), chr(92) || chr(92) || 'b'), chr(92) || 'u', chr(92) || chr(92) || 'u')::jsonb`
}

export const postgresSummary = postgresJournalJson("summary")
