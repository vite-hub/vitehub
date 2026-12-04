import { execFileSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const url = process.argv[2]
if (!url) throw new Error("Pass the site URL.")
const collections = [["authors", "authors", ".yaml"], ["changelog", "changelog", ".md"], ["blog", "blog", ".md"]]

const vitehub = (...args) => execFileSync("pnpm", ["exec", "vitehub", "content", ...args, "--url", url, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })

for (const [collection, folder, extension] of collections) {
  for (const file of readdirSync(folder).filter(name => name.endsWith(extension)).sort()) {
    const id = file.slice(0, -extension.length)
    vitehub("edit", collection, id, "--file", join(folder, file), "--override-lease")
    console.log(`saved ${collection}/${id}`)
  }
  vitehub("publish", "--collection", collection, "--yes")
  console.log(`published ${collection}`)
}
