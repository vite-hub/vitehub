import type { SettleAgentQuota } from "../capability-runtime.ts"

export const pendingQuotaAdmission = new WeakSet<object>()

export function quotaAdmission(context: object, reserve: () => Promise<SettleAgentQuota>) {
  pendingQuotaAdmission.add(context)
  return async () => {
    const settle = await reserve()
    pendingQuotaAdmission.delete(context)
    return settle
  }
}
