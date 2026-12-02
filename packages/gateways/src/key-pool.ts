interface KeyPoolState {
  next: number
  until: Map<string, number>
}

const states = new WeakMap<readonly unknown[], KeyPoolState>()

/** How long a failed key rests when the provider names no reset time. */
export const aiGatewayKeyCoolDownMs: number = 60 * 60 * 1000

function stateOf(keys: readonly unknown[]): KeyPoolState {
  let state = states.get(keys)
  if (!state) {
    state = { next: 0, until: new Map() }
    states.set(keys, state)
  }
  return state
}

/** The label of the key at `index`: the gateway name and its 1-based position, such as `anthropic#2`. It never holds the secret. */
export function aiGatewayKeyLabel(name: string, index: number): string {
  return `${name}#${index + 1}`
}

/**
 * Pick the next usable key in round-robin order. When all candidates rest, use the one that rests the shortest.
 * Return the excluded key only when no other key resolves, without advancing the rotation.
 */
export function selectAiGatewayKey(keys: readonly unknown[], values: readonly (string | undefined)[], options: { advance: boolean, avoidApiKey?: string }): number | undefined {
  const state = stateOf(keys)
  const now = Date.now()
  for (const [value, until] of state.until) {
    if (until <= now) state.until.delete(value)
  }
  let excluded: number | undefined
  let resting: number | undefined
  let earliest = Infinity
  let chosen: number | undefined
  for (let offset = 0; offset < keys.length; offset++) {
    const index = (state.next + offset) % keys.length
    const value = values[index]
    if (!value) continue
    if (value === options.avoidApiKey) {
      excluded ??= index
      continue
    }
    const until = state.until.get(value)
    if (until === undefined) {
      chosen = index
      break
    }
    if (until < earliest) {
      earliest = until
      resting = index
    }
  }
  chosen ??= resting
  if (chosen !== undefined && options.advance) state.next = (chosen + 1) % keys.length
  return chosen ?? excluded
}

/** Rest a resolved key until `until` (epoch milliseconds), regardless of its position in the pool. */
export function coolDownAiGatewayKey(gateway: { apiKey?: unknown }, value: string, until: number): void {
  const keys = gateway.apiKey
  if (!Array.isArray(keys)) return
  stateOf(keys).until.set(value, until)
}
