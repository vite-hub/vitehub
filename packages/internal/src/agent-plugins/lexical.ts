/** Whether a relative path stays below the directory that it is resolved against, for any such directory. */
export function isLexicallyContained(relativePath: string): boolean {
  if (relativePath.startsWith("/")) return false
  let depth = 0
  for (const segment of relativePath.split("/")) {
    if (segment === "..") depth--
    else if (segment !== "" && segment !== ".") depth++
    if (depth < 0) return false
  }
  return true
}

/** The directory that a stdio `cwd` value is rooted in and the rest of the path, or `undefined` for another form. */
export function stdioCwdForm(cwd: string): { base: "root" | "data", rest: string } | undefined {
  if (cwd.startsWith("./")) return { base: "root", rest: cwd.slice(2) }
  const [, name, rest] = /^\$\{PLUGIN_(ROOT|DATA)\}(?:\/(.*))?$/s.exec(cwd) ?? []
  return name ? { base: name === "ROOT" ? "root" : "data", rest: rest ?? "" } : undefined
}

/** Whether a path is absolute on POSIX or on Windows: it starts with a separator or a drive letter and a separator. */
export function isAbsoluteHostPath(path: string): boolean {
  return /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path)
}
