/* Typed operation calls for Vue pages mounted by the Console. The host provides the selected project's caller. */
import { inject } from "vue"

import { consoleClientErrorDiagnostics } from "../console-client-diagnostics.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"

declare global {
  interface ViteHubConsoleOperations {}
}

type Args<Input> = Record<string, never> extends Input ? [input?: Input] : [input: Input]
type Call<Operations, Name extends string> = Name extends keyof Operations
  ? Operations[Name] extends { name?: undefined, input: StandardSchemaV1<infer Input>, run: (...args: never[]) => infer Output }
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
  if (!app) throw consoleClientErrorDiagnostics.VITE_HUB_CONSOLE_APP_CONTEXT_MISSING()
  return app
}
