/**
 * The journal stores JSON.stringify output. Keep Unicode escapes as text in
 * the index so JSONB never decodes a null byte or a lone surrogate. Mark
 * literal backslashes first so a literal escape stays distinct. Apply the
 * same projection to lookup values and leave the stored summary unchanged.
 */
export function postgresSummaryIndex(field: SummaryField) {
  return `left(${summaryValue(field)}, 200)`
}

function postgresJournalJson(expression: string) {
  return `replace(replace(${expression}, chr(92) || chr(92), chr(92) || chr(92) || 'b'), chr(92) || 'u', chr(92) || chr(92) || 'u')::jsonb`
}

type SummaryField = "authUserId" | "origin" | "threadId"

function summaryValue(field: SummaryField) {
  return `(${postgresJournalJson("summary")} ->> '${field}')`
}

export function postgresSummaryMatch(field: SummaryField, parameter: string) {
  const value = `(${postgresJournalJson(parameter)} #>> '{}')`
  return `${postgresSummaryIndex(field)} = left(${value}, 200) AND ${summaryValue(field)} = ${value}`
}
