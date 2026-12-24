/** Prompts use stderr so a person can pipe stdout while answering questions or logging in. */
import process from "node:process"
import { createInterface } from "node:readline/promises"

import { detect } from "readerly/detect"
import { canPrompt } from "readerly/prompt"

export function interactiveTerminal(env: NodeJS.ProcessEnv): boolean {
  return canPrompt(detect({ env, stdout: process.stderr }))
}

export async function confirmOnTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(?:es)?$/iu.test((await terminal.question(question)).trim())
  }
  finally {
    terminal.close()
  }
}
