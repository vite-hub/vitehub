import type { Harness, Session } from "ai-harnesses"

export type OpenFixtureOptions = Parameters<Harness<{ environment: Record<string, string>, settings: Record<string, unknown> }, unknown>["open"]>[0]

export function fixtureSession(options: OpenFixtureOptions, onStart?: (text: string) => Promise<void>, text?: string): Session {
  const close = async () => {}
  options.onConnect({ close })
  return {
    id: options.threadId,
    attachmentsDirectory: options.cwd,
    resumed: false,
    capabilities: { steer: false },
    close,
    async start(input) {
      await onStart?.(input.text)
      return {
        id: "turn-1",
        events: {
          async *[Symbol.asyncIterator]() {
            if (text) yield { type: "text", phase: "final", id: "answer", text }
            yield { type: "terminal", outcome: "completed" }
          },
        },
        interrupt: async () => {},
        respond: async () => {},
        steer: async () => "unsupported",
      }
    },
  }
}
