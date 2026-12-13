import type { AgentRuntimeContext } from "../types.ts"
import { agentWorkflowExecutionContextKey } from "./workflow-execution.ts"

const invocationRecoveryTasksByMemo = new WeakMap<AgentRuntimeContext["memo"], Array<Promise<void>>>()

export function agentInvocationRecoveryTasks(context: AgentRuntimeContext): Array<Promise<void>> {
  return invocationRecoveryTasksByMemo.get(context.memo) || []
}

function ensureAgentInvocationRecoveryTasks(context: AgentRuntimeContext): Array<Promise<void>> {
  let tasks = invocationRecoveryTasksByMemo.get(context.memo)
  if (!tasks) {
    tasks = []
    invocationRecoveryTasksByMemo.set(context.memo, tasks)
  }
  return tasks
}

export function registerAgentInvocationRecovery(context: AgentRuntimeContext, promise: Promise<unknown>): void {
  const task = Promise.resolve(promise).then(() => {}, () => {})
  const tasks = ensureAgentInvocationRecoveryTasks(context)
  tasks.push(task)
  void task.then(() => {
    const index = tasks.indexOf(task)
    if (index !== -1) tasks.splice(index, 1)
    if (tasks.length === 0) invocationRecoveryTasksByMemo.delete(context.memo)
  })
  // SAFETY: The internal owner establishes the exact asserted Agent runtime contract.
  if (!(context as AgentRuntimeContext & { [agentWorkflowExecutionContextKey]?: boolean })[agentWorkflowExecutionContextKey]) {
    try {
      context.waitUntil(task)
    }
    catch {
      console.warn("[vitehub] Could not register the Agent Invocation recovery task with waitUntil.")
    }
  }
}
