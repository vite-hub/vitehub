import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { loadReleases, parseReleaseFile, validateRelease } from "./releases.mjs"

const releasesDir = resolve(dirname(fileURLToPath(import.meta.url)), "../releases")
const { values: { tag } } = parseArgs({ options: { tag: { type: "string" } } })
const releases = tag === undefined ? loadReleases(releasesDir) : [loadRequiredRelease(tag)]

function loadRequiredRelease(tag) {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new Error(`Invalid release tag: ${tag}`)
  }
  const file = `${tag}.md`
  const path = resolve(releasesDir, file)
  if (!existsSync(path)) {
    throw new Error(`Missing release notes: docs/releases/${file}. Follow the release steps in CONTRIBUTING.md.`)
  }
  return { file, ...parseReleaseFile(readFileSync(path, "utf8"), file) }
}

if (!releases.length) {
  console.error(`No release notes found in ${releasesDir}.`)
  process.exit(1)
}

const errors = []
for (const release of releases) {
  errors.push(...validateRelease(release, release.file))
}

if (errors.length) {
  for (const error of errors) console.error(error)
  process.exit(1)
}

console.log(`Validated ${releases.length} release files: ${releases.map((item) => item.version).join(", ")}`)
