import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { generateReleaseNotes } from "./releases.mjs"

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith("--")) continue
    const key = arg.slice(2)
    const next = argv[index + 1]
    if (!next || next.startsWith("--")) {
      args[key] = true
    } else {
      args[key] = next
      index++
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const version = typeof args.version === "string" ? args.version : ""
const fromRef = typeof args.from === "string" ? args.from : ""
const toRef = typeof args.to === "string" ? args.to : "HEAD"
const date = typeof args.date === "string" ? args.date : new Date().toISOString().slice(0, 10)
const title = typeof args.title === "string" ? args.title : undefined
const write = Boolean(args.write)

if (!version || !fromRef) {
  console.error("Usage: node docs/scripts/generate-release-notes.mjs --version vX.Y.Z --from vPrev [--to HEAD] [--date YYYY-MM-DD] [--title \"...\"] [--write]")
  process.exit(1)
}

const output = execFileSync("git", ["log", `${fromRef}..${toRef}`, "--no-merges", "--format=%s"], {
  cwd: rootDir,
  encoding: "utf8",
})
const commits = output.split("\n").map((line) => line.trim()).filter(Boolean)
const markdown = generateReleaseNotes({ version, date, title, commits })

if (write) {
  const target = resolve(rootDir, "docs/releases", `${version}.md`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, markdown, "utf8")
  console.log(`Wrote ${target}`)
} else {
  process.stdout.write(markdown)
}
