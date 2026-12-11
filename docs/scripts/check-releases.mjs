import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadReleases, validateRelease } from "./releases.mjs"

const releasesDir = resolve(dirname(fileURLToPath(import.meta.url)), "../releases")
const releases = loadReleases(releasesDir)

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
