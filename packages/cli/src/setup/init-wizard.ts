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
  const output = process.stderr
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
    confirm: async options => answer<boolean>(await clack.confirm({ ...options, output })),
    error: message => clack.log.error(message, { output }),
    multiselect: async ({ message, options }) => answer<string[]>(await clack.multiselect<string>({ message, options: [...options], output, required: false })).map(value => pick(options, value)),
    select: async ({ initialValue, message, options }) => pick(options, answer<string>(await clack.select<string>({ message, options: [...options], output, ...(initialValue ? { initialValue } : {}) }))),
    text: async ({ defaultValue, message }) => answer<string>(await clack.text({ defaultValue, message, output, placeholder: defaultValue })) || defaultValue,
  }
}

/** The features that a picker offers on `host`: every feature that the host supports and that is not always on. */
export function pickableFeatures(host: ViteHubHost): InitPromptOption<FeatureId>[] {
  return featureIds
    .filter(id => !features[id].enabledByDefault && featureSupport(id, host).level !== "unsupported")
    .map(id => ({ hint: features[id].summary.replaceAll("`", ""), label: features[id].title, value: id }))
}

export async function askOption(prompts: InitPrompts, item: SetupMissing): Promise<string | undefined> {
  if (item.choices?.length) {
    const options = item.choices.map(choice => typeof choice === "string" ? { label: choice, value: choice } : { label: choice.name ?? choice.id, value: choice.id })
    return await prompts.select({ message: `Choose ${item.field}`, options })
  }
  if (item.field === "i18n.locales") {
    return await prompts.text({ defaultValue: "", message: 'Enter i18n.locales as a JSON array, such as ["en","es"]' })
  }
}
import process from "node:process"
