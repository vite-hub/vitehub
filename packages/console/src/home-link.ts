/**
 * Reads the home link of a self-hosted Console from its server env. It is set only when
 * `VITEHUB_CONSOLE_HOME_LINK_LABEL` and an `https:` `VITEHUB_CONSOLE_HOME_LINK_URL` are both there.
 */
import { readConsoleRuntimeEnv } from "./runtime-env.ts"

export interface ConsoleHomeLink {
  href: string
  label: string
}

export function consoleHomeLink(): ConsoleHomeLink | undefined {
  const label = readConsoleRuntimeEnv("VITEHUB_CONSOLE_HOME_LINK_LABEL")?.trim()
  const url = readConsoleRuntimeEnv("VITEHUB_CONSOLE_HOME_LINK_URL")?.trim()
  if (!label || !url || !URL.canParse(url)) return
  const { href, protocol } = new URL(url)
  return protocol === "https:" ? { href, label } : undefined
}
