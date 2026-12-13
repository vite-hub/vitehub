/** Prompts use stderr so a person can pipe stdout while answering questions or logging in. */
import { detect } from "readerly/detect"
import { canPrompt } from "readerly/prompt"

export function interactiveTerminal(env: NodeJS.ProcessEnv): boolean {
  return canPrompt(detect({ env, stdout: process.stderr }))
}
