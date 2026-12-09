import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"
import type { Result } from "@vite-hub/runtime"
import type { BrowserCapabilities, BrowserClient } from "../src/index.ts"

export async function ok<TData>(result: Promise<Result<TData>>): Promise<TData> {
  const [error, data] = await result
  if (error) throw error.code === "BROWSER_SESSION_FAILED" ? error.cause : error
  return data
}

export function testCapabilities(flags: { extensions?: boolean, liveHandoff?: boolean } = {}): BrowserCapabilities {
  return defineDriverCapabilities("test", {
    actions: ["content", "markdown", "screenshot"],
    extensions: flags.extensions ?? false,
    fullChromium: true,
    idleTimeout: true,
    liveHandoff: flags.liveHandoff ?? false,
    maxViewport: { height: 10_000, width: 10_000 },
    publicNetwork: ["requests"],
    scale: true,
  }, {
    extensions: "The test driver loads no extensions.",
    fullChromium: "The test driver has no Chromium.",
    idleTimeout: "The test driver has no idle timeout.",
    liveHandoff: "The test driver has no live handoff.",
    scale: "The test driver has no scale.",
  })
}

async function settle(run: () => Promise<unknown>): Promise<[unknown, unknown]> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [error, undefined]
  }
}

export function settledClient(client: BrowserClient): BrowserClient {
  const raw = client as unknown as { open: (...args: unknown[]) => Promise<Record<string, unknown>> }
  return {
    open: (...args: unknown[]) => settle(async () => {
      const session = await raw.open(...args)
      const attach = session.attach as (...args: unknown[]) => Promise<unknown>
      return { ...session, attach: (...attachArgs: unknown[]) => settle(() => attach(...attachArgs)) }
    }),
  } as unknown as BrowserClient
}
