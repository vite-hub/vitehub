/** SQLite WASM reads a literal mode option in the query, before it decodes the file name. */
export function sqliteFileUrlParts(url: string): { file: string, memory: boolean } {
  const beforeFragment = url.split("#", 1)[0]!
  const file = beforeFragment.split("?", 1)[0]!
  const memory = beforeFragment.length > file.length && beforeFragment.slice(file.length + 1).split("&").includes("mode=memory")
  return { file, memory }
}
