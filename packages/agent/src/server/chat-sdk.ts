let chatSdk: Promise<typeof import("chat")> | undefined

/** Loads and caches the `"chat"` SDK runtime module on first use. */
export function loadChatSdk(): Promise<typeof import("chat")> {
  return chatSdk ??= import("chat").catch((error: unknown) => {
    chatSdk = undefined
    throw error
  })
}
