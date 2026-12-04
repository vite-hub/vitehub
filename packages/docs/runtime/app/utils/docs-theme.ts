import defu from "defu"

type DocsThemeUi = Record<string, unknown>

export interface DocsThemeScope {
  ui: Record<string, unknown>
  props: Record<string, unknown>
}

export function docsThemeScope(theme: DocsThemeUi): DocsThemeScope {
  const scope: DocsThemeScope = { ui: {}, props: {} }
  for (const [name, entry] of Object.entries(theme)) {
    if (name === "colors" || name === "icons" || !isRecord(entry)) continue
    if (name === "prose") {
      const prose = docsThemeScope(entry)
      scope.ui.prose = prose.ui
      if (Object.keys(prose.props).length) scope.props.prose = prose.props
      continue
    }
    const slots = isRecord(entry.slots) ? entry.slots : typeof entry.base === "string" ? { base: entry.base } : null
    if (slots) scope.ui[name] = slots
    if (isRecord(entry.defaultVariants)) scope.props[name] = entry.defaultVariants
  }
  return scope
}

export function resolveDocsTheme(scope: DocsThemeScope, ui: DocsThemeUi = {}): DocsThemeScope {
  if (!Object.keys(scope.ui).length && !Object.keys(scope.props).length) return scope
  return defu(docsThemeScope(ui), scope)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
