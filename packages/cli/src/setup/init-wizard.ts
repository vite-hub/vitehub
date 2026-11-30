import { featureIds, features, featureSupport } from "@vite-hub/internal/features"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { setupExitCodes, setupFailure } from "./envelope.ts"

import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import type { SetupMissing } from "./envelope.ts"

/** One choice of a `select` or `multiselect` question. */
export interface InitPromptOption<T extends string> {
  value: T
  label: string
  hint?: string
}

/**
 * The questions of the `vitehub init` wizard. Each one resolves with the answer and rejects with `CLI_R0004` when the
 * user cancels. Tests pass a fake.
 */
export interface InitPrompts {
  text: (options: { message: string, defaultValue: string }) => Promise<string>
  select: <T extends string>(options: { message: string, options: readonly InitPromptOption<T>[], initialValue?: T }) => Promise<T>
  multiselect: <T extends string>(options: { message: string, options: readonly InitPromptOption<T>[] }) => Promise<T[]>
  confirm: (options: { message: string, initialValue: boolean }) => Promise<boolean>
  /** Shows an error and lets the wizard ask again. */
  error: (message: string) => void
}

function cancelled(): Error {
  return setupFailure(cliErrorDiagnostics.CLI_R0004({ message: "[vitehub] The setup was cancelled. Nothing was written." }), setupExitCodes.error)
}

/** The wizard on the terminal, with `@clack/prompts`. It loads only when `vitehub init` runs interactively. */
export async function terminalPrompts(): Promise<InitPrompts> {
  const clack = await import("@clack/prompts")
  const answer = <T>(value: T | symbol): T => {
    if (clack.isCancel(value) || typeof value === "symbol") throw cancelled()
    return value
  }
  const pick = <T extends string>(options: readonly InitPromptOption<T>[], value: string): T => {
    const found = options.find(option => option.value === value)
    if (!found) throw cancelled()
    return found.value
  }
  return {
    confirm: async options => answer<boolean>(await clack.confirm(options)),
    error: message => clack.log.error(message),
    multiselect: async ({ message, options }) => answer<string[]>(await clack.multiselect<string>({ message, options: [...options], required: false })).map(value => pick(options, value)),
    select: async ({ initialValue, message, options }) => pick(options, answer<string>(await clack.select<string>({ message, options: [...options], ...(initialValue ? { initialValue } : {}) }))),
    text: async ({ defaultValue, message }) => answer<string>(await clack.text({ defaultValue, message, placeholder: defaultValue })) || defaultValue,
  }
}

/** The features that a picker offers on `host`: every feature that the host supports and that is not always on. */
export function pickableFeatures(host: ViteHubHost): InitPromptOption<FeatureId>[] {
  return featureIds
    .filter(id => !features[id].enabledByDefault && featureSupport(id, host).level !== "unsupported")
    .map(id => ({ hint: features[id].summary.replaceAll("`", ""), label: features[id].title, value: id }))
}

/**
 * Asks for the missing provider options, such as `email.driver`, and returns them as `--option` values. Returns
 * `undefined` when an input has no choices to pick from, so the caller reports the original error.
 */
export async function askMissingOptions(prompts: InitPrompts, missing: readonly SetupMissing[]): Promise<string[] | undefined> {
  if (!missing.length || missing.some(item => !item.choices?.length)) return undefined
  const options: string[] = []
  for (const item of missing) {
    const values = item.choices!.map(choice => typeof choice === "string" ? { label: choice, value: choice } : { label: choice.name ?? choice.id, value: choice.id })
    options.push(`${item.field}=${await prompts.select({ message: `Choose ${item.field}`, options: values })}`)
  }
  return options
}
