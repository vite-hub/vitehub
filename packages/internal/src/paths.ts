import { isAbsolute, relative, sep } from "node:path"

/**
 * True when `path` is `root` or a path below it. Both paths resolve from the working directory first. A child name
 * that starts with `..`, such as `..notes`, is inside. Only a `..` segment or another drive leaves `root`.
 */
export function isPathInside(root: string, path: string): boolean {
  const next = relative(root, path)
  return next !== ".." && !next.startsWith(`..${sep}`) && !isAbsolute(next)
}
