const drizzleRange = "1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"

const installRanges: Readonly<Record<string, string>> = {
  "drizzle-kit": drizzleRange,
  "drizzle-orm": drizzleRange,
}

/**
 * The package manager argument that installs `name`, such as `drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0`. Drizzle tags 0.x as
 * `latest` and the next 1.0 candidate as `rc`, so a plain name installs a version that ViteHub cannot import. npm saves
 * the range as written, and an exact version would be saved as `^1.0.0-rc.5`, which also matches later candidates.
 * Other packages keep their name. Feature catalogs, status, and removal use the plain name.
 */
export function installSpecifier(name: string): string {
  const range = Object.hasOwn(installRanges, name) ? installRanges[name] : undefined
  return range ? `${name}@${range}` : name
}

export function quoteSupportedInstallSpecifier(value: string): string | undefined {
  const separator = value.indexOf("@", 1)
  if (separator < 0) return undefined
  const name = value.slice(0, separator)
  return Object.hasOwn(installRanges, name) && value === installSpecifier(name) ? `"${value}"` : undefined
}

export function formatInstallArgument(value: string): string {
  return quoteSupportedInstallSpecifier(value) ?? (/^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`)
}
