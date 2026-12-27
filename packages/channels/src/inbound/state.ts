/** A lock that `acquireLock()` returns. It matches the Chat SDK `Lock`. */
export interface WebhookStateLock {
  expiresAt: number
  threadId: string
  token: string
}

/**
 * The State methods that the webhook inbox and queue call. A Chat SDK `StateAdapter` has all of them, so the Agent
 * State and any Chat SDK State work as they are.
 */
export interface WebhookStateAdapter {
  acquireLock: (threadId: string, ttlMs: number) => Promise<WebhookStateLock | null>
  appendToList: (key: string, value: unknown, options?: { maxLength?: number, ttlMs?: number }) => Promise<void>
  delete: (key: string) => Promise<void>
  forceReleaseLock?: (threadId: string) => Promise<void>
  get: (key: string) => Promise<unknown>
  getList: (key: string) => Promise<unknown[]>
  /** Reads a list in pages. States without it return the whole list from `getList()`. */
  getListPage?: (key: string, after: number, limit: number) => Promise<Array<{ cursor: number, value: unknown }>>
  /** Reads `keys` in one request. Missing keys read as `null`. */
  getMany?: (keys: readonly string[]) => Promise<unknown[]>
  releaseLock: (lock: WebhookStateLock) => Promise<void>
  set: (key: string, value: unknown, ttlMs?: number) => Promise<void>
}
