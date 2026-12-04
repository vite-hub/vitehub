import theme from "#docs/theme"

import { resolveDocsTheme } from "../utils/docs-theme"

export function withDocsTheme<T extends Record<string, string | undefined>>(component: string, ui: T): T {
  if (!theme.ui[component]) return ui
  const design = resolveDocsTheme(theme, useAppConfig().ui).ui[component] as Record<string, string | undefined>
  return Object.fromEntries(Object.entries(ui).map(([slot, classes]) => [slot, [design[slot], classes].filter(Boolean).join(" ") || undefined])) as T
}
