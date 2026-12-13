import { lookupDrizzleDatabase as lookup } from "./idempotency.ts"
import { createOutbox } from "./runtime/outbox.ts"

import type { Outbox } from "./runtime/outbox.ts"

export { afterCommit, joinTransaction } from "./runtime/after-commit.ts"
export type { Outbox, OutboxClaimOptions, OutboxEntry, OutboxListFilter, OutboxMessage, OutboxNamespaceOption, OutboxPruneOptions, OutboxSettleOptions } from "./runtime/outbox.ts"

const outboxes = new WeakMap<object, Outbox>()

export interface UseOutboxOptions {
  /** The Database that keeps the outbox. Default: the default or only Database. */
  database?: string
}

/**
 * The outbox of a Database, in its table `vitehub_outbox`, which the first call creates: messages saved in a transaction
 * and sent after it commits. Works on every Database driver. Queue sends with `{ transaction: tx }` use it, so most apps
 * read it only through `vitehub queue outbox`.
 */
export function useOutbox(options: UseOutboxOptions = {}): Outbox {
  const { db } = lookup(options.database)
  let outbox = outboxes.get(db)
  if (!outbox) {
    outbox = createOutbox(db)
    outboxes.set(db, outbox)
  }
  return outbox
}
