const resetKey = Symbol.for("vitehub.agent.resetWorkspaceDefinitions")

export function installAgentWorkspaceReset(reset: () => void): void {
  Reflect.set(globalThis, resetKey, reset)
}

export function clearAgentWorkspaceDefinitions(): void {
  const reset = Reflect.get(globalThis, resetKey)
  if (typeof reset !== "function") return
  reset()
  Reflect.deleteProperty(globalThis, resetKey)
}
