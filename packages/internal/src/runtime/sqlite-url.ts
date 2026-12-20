/** SQLite WASM reads a literal mode option in the query, before it decodes the file name. */
export function sqliteFileUrlParts(url: string): { file: string, memory: boolean } {
  const file = url.split(/[?#]/, 1)[0]!
  const memory = url[file.length] === "?" && url.slice(file.length + 1).split("&").includes("mode=memory")
  return { file, memory }
}
