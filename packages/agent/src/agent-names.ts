declare global {
  interface ViteHubAgentRegistry {}
}

/** The Agent names in `TRegistry`. With no names, any string. */
export type AgentNameIn<TRegistry> = [keyof TRegistry] extends [never] ? string : Extract<keyof TRegistry, string>

/**
 * The name of a discovered Agent Definition. ViteHub writes the names to `.vitehub/types/agents.d.ts` from
 * `server/agents` and `*.agent.ts` files. Before it does, any name type checks.
 */
export type ViteHubAgentName = AgentNameIn<ViteHubAgentRegistry>
