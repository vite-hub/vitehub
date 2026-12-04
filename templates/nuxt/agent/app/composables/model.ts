import type { ModelId } from "#shared/models"
import { defaultModel } from "#shared/models"

export function useChatModel() {
  return useCookie<ModelId>("model", { default: () => defaultModel, maxAge: 60 * 60 * 24 * 365, sameSite: "lax" })
}
