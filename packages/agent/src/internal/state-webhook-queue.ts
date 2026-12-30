/** The value of a delivery that failed for good. It keeps its row until the same delivery ID arrives again. */
export const FAILED_WEBHOOK_DELIVERY_VALUE = `{"failed":true}`

/**
 * A handled delivery keeps its row, to reject a repeated delivery ID, with `{}` or the failed value. The `_unsettled`
 * index of the webhook queue table leaves those rows out, so the reads that an idle queue repeats do not grow with them.
 * A query uses the index when its WHERE holds `status != 'completed'` or this term as written. The term has no JSON
 * lookup, because Postgres has no statistics for one and then plans as if the index held every row.
 */
export const UNSETTLED_WEBHOOK_VALUE = `value NOT IN ('{}', '${FAILED_WEBHOOK_DELIVERY_VALUE}')`

/** The partial index on deliveries that still need work: not completed, or completed with a channel delivery to settle. */
export function unsettledWebhookIndex(table: string): string {
  return `CREATE INDEX IF NOT EXISTS idx_${table}_unsettled ON ${table}(scope) WHERE status != 'completed' OR ${UNSETTLED_WEBHOOK_VALUE}`
}
