const repeatedStepInputs = new WeakSet<object>()

export function markRepeatedStepInput<T extends object>(input: T): T {
  repeatedStepInputs.add(input)
  return input
}

export function isRepeatedStepInput(input: unknown): boolean {
  return typeof input === "object" && input !== null && repeatedStepInputs.has(input)
}
