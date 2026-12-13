/* Typed access to the project selected by the Console that mounted this Vue page. */
import { inject } from "vue"

export const consoleRoute = "/_vitehub"

export type { ConsoleAgentInvocationInput } from "./console/runtime/rpc.ts"

declare global {
  interface ViteHubConsoleOperations {}
}

type Args<Input> = Record<string, never> extends Input ? [input?: Input] : [input: Input]
type Call<Operations, Name extends string> = Name extends keyof Operations
  ? Operations[Name] extends { name?: undefined, run: (input: infer Input, ...rest: never[]) => infer Output }
    ? (...args: Args<Input>) => Promise<Awaited<Output>>
    : UntypedCall
  : UntypedCall
type UntypedCall = (input?: Record<string, unknown>) => Promise<unknown>

export interface ConsoleApp<Operations = ViteHubConsoleOperations> {
  call<Name extends string>(name: Name, ...args: Parameters<Call<Operations, Name>>): ReturnType<Call<Operations, Name>>
}

/** Call your project's server operations from a Vue page in console/. */
export function useConsole<Operations = ViteHubConsoleOperations>(): ConsoleApp<Operations> {
  const app = inject<ConsoleApp<Operations>>(Symbol.for("vitehub.console.app"))
  if (!app) throw new Error("Call useConsole() in a Console app page.")
  return app
}
