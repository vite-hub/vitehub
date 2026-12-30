type AgentChatRoutesModule = typeof import("./chat-routes.ts")

let chatRoutes: Promise<AgentChatRoutesModule> | undefined

export function loadAgentChatRoutes(): Promise<AgentChatRoutesModule> {
  if (!chatRoutes) {
    chatRoutes = import("./chat-routes.ts").catch((error: unknown) => {
      chatRoutes = undefined
      throw error
    })
  }
  return chatRoutes
}

export function loadedAgentChatRoutes(): Promise<AgentChatRoutesModule> | undefined {
  return chatRoutes
}
