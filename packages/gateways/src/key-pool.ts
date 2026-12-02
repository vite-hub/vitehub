interface KeyPoolState {
  next: number
  until: number[]
}

const states = new WeakMap<readonly unknown[], KeyPoolState>()

/** How long a failed key rests when the provider names no reset time. */
export const aiGatewayKeyCoolDownMs: number = 60 * 60 * 1000

function stateOf(keys: readonly unknown[]): KeyPoolState {
  let state = states.get(keys)
  if (!state) {
    state = { next: 0, until: [] }
    states.set(keys, state)
  }
  return state
}

/** The label of the key at `index`: the gateway name and its 1-based position, such as `anthropic#2`. It never holds the secret. */
export function aiGatewayKeyLabel(name: string, index: number): string {
  return `${name}#${index + 1}`
}

/**
 * Pick the next usable key in round-robin order. `available[index]` is true when the key resolved to a value. A key that
 * rests is skipped; when every available key rests, the one that rests the shortest is used, so the provider reports its own error.
 */
export function selectAiGatewayKey(keys: readonly unknown[], available: readonly boolean[], options: { advance: boolean, now?: number }): number | undefined {
  const state = stateOf(keys)
  const now = options.now ?? Date.now()
  let resting: number | undefined
  let chosen: number | undefined
  for (let offset = 0; offset < keys.length; offset++) {
    const index = (state.next + offset) % keys.length
    if (!available[index]) continue
    const until = state.until[index] ?? 0
    if (until <= now) {
      chosen = index
      break
    }
    if (resting === undefined || until < (state.until[resting] ?? 0)) resting = index
  }
  chosen ??= resting
  if (chosen !== undefined && options.advance) state.next = (chosen + 1) % keys.length
  return chosen
}

/** Rest the key that `label` names, such as `anthropic#2`, until `until` (epoch milliseconds). */
export function coolDownAiGatewayKey(gateway: { apiKey?: unknown }, label: string, until: number): void {
  const keys = gateway.apiKey
  if (!Array.isArray(keys)) return
  const index = Number(label.slice(label.lastIndexOf("#") + 1)) - 1
  if (Number.isInteger(index) && index >= 0 && index < keys.length) stateOf(keys).until[index] = until
}
