import { stateDiagnostics } from "../state-diagnostics.ts"
import type { Lock, StateAdapter } from "chat"

/** State storage that retains its data across process and host restarts. */
export interface DurableAgentStateAdapter extends StateAdapter {
  readonly durable: true
}

export type AgentStateCacheMutation = { key: string, type: "delete" } | { key: string, type: "set", value: unknown, ttlMs?: number }

export interface AcquireLockWithResult {
  contentionApplied?: boolean
  lock: Lock | null
  values: unknown[]
}

/** Cache mutations and the live lease check must commit in one backend transaction. */
export interface AtomicAgentStateLockAdapter extends StateAdapter {
  mutateWithLock(lock: Lock, mutations: readonly AgentStateCacheMutation[]): Promise<boolean>
  /**
   * Takes the lock and, only when it gets it, applies `mutations` and reads `keys`, in one request. When another
   * holder owns the lock and `onContentionMutations` is provided, applies those mutations in the same transaction and
   * returns `contentionApplied: true`. Optional: `acquireLockWith()` sends one request per step without it. On
   * Cloudflare each request is a Durable Object request.
   */
  acquireLockWith?(
    threadId: string,
    ttlMs: number,
    mutations: readonly AgentStateCacheMutation[],
    keys: readonly string[],
    onContentionMutations?: readonly AgentStateCacheMutation[],
  ): Promise<AcquireLockWithResult>
  /**
   * Applies `mutations` while the lease is live, releases the lock, then reads `keys`, in one request. `committed` is
   * `false` when the lease was lost, and the mutations then do not apply. Optional, like `acquireLockWith`.
   */
  releaseLockWith?(lock: Lock, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]): Promise<{ committed: boolean, values: unknown[] }>
  /** Reads `keys` in one request. Missing keys read as `null`. Optional, like `acquireLockWith`. */
  getMany?(keys: readonly string[]): Promise<unknown[]>
  /** Reads multiple lists in one request. Missing or expired lists read as `[]`. Optional, like `getMany`. */
  getLists?(keys: readonly string[]): Promise<unknown[][]>
  /** Colocate cache and locks without changing existing cache keys or storage identity. */
  forCacheLocks?(): AtomicAgentStateLockAdapter
}

export function requireAtomicAgentStateLock(state: StateAdapter): AtomicAgentStateLockAdapter {
  // SAFETY: The State contract may include optional extension methods, checked below before use.
  const candidate = state as Partial<AtomicAgentStateLockAdapter>
  if (typeof candidate.mutateWithLock !== "function") {
    throw stateDiagnostics.AGENT_STATE_ATOMIC_LOCK_MISSING()
  }
  // SAFETY: The adapter explicitly implements the atomic mutation contract checked above.
  return candidate as AtomicAgentStateLockAdapter
}

/** Durable State retains Channel cursors across process and host restarts. */
export function isDurableAgentState(state: StateAdapter): state is DurableAgentStateAdapter {
  return typeof state === "object" && state !== null && "durable" in state && state.durable === true
}

/** Takes the lock, then applies `mutations` and reads `keys` when it got it. A missing key reads as `null`. */
export async function acquireLockWith(
  state: AtomicAgentStateLockAdapter,
  threadId: string,
  ttlMs: number,
  mutations: readonly AgentStateCacheMutation[],
  keys: readonly string[],
  onContentionMutations?: readonly AgentStateCacheMutation[],
): Promise<AcquireLockWithResult> {
  if (state.acquireLockWith) return await state.acquireLockWith(threadId, ttlMs, mutations, keys, onContentionMutations)
  return await acquireLockWithSeparateCalls(state, threadId, ttlMs, mutations, keys)
}

export async function acquireLockWithSeparateCalls(
  state: AtomicAgentStateLockAdapter,
  threadId: string,
  ttlMs: number,
  mutations: readonly AgentStateCacheMutation[],
  keys: readonly string[],
): Promise<AcquireLockWithResult> {
  const lock = await state.acquireLock(threadId, ttlMs)
  if (!lock) return { lock, values: [] }
  try {
    if (!mutations.length || await state.mutateWithLock(lock, mutations)) {
      return { lock, values: await Promise.all(keys.map(key => state.get(key))) }
    }
  }
  catch (error) {
    await state.releaseLock(lock).catch(() => undefined)
    throw error
  }
  await state.releaseLock(lock)
  return { lock: null, values: [] }
}

/** Reads `keys`, using a single batched RPC when the State adapter supports it. */
export async function getManyCacheValues(state: AtomicAgentStateLockAdapter, keys: readonly string[]): Promise<unknown[]> {
  if (state.getMany) return await state.getMany(keys)
  return await Promise.all(keys.map(key => state.get(key)))
}

/** Applies `mutations` under the lease, releases the lock, then reads `keys`. A missing key reads as `null`. */
export async function releaseLockWith(
  state: AtomicAgentStateLockAdapter,
  lock: Lock,
  mutations: readonly AgentStateCacheMutation[],
  keys: readonly string[],
): Promise<{ committed: boolean, values: unknown[] }> {
  if (state.releaseLockWith) return await state.releaseLockWith(lock, mutations, keys)
  return await releaseLockWithSeparateCalls(state, lock, mutations, keys)
}

export async function releaseLockWithSeparateCalls(
  state: AtomicAgentStateLockAdapter,
  lock: Lock,
  mutations: readonly AgentStateCacheMutation[],
  keys: readonly string[],
): Promise<{ committed: boolean, values: unknown[] }> {
  let committed: boolean
  try {
    committed = await state.mutateWithLock(lock, mutations)
  }
  finally {
    await state.releaseLock(lock)
  }
  return { committed, values: await Promise.all(keys.map(key => state.get(key))) }
}
