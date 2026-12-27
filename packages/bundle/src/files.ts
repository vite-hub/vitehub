import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

import type { BundleEnvironmentReport } from "./types.ts"

/** Folder of the environment reports, relative to the project root. */
export const bundleReportDir = ".vitehub/bundle"
const bundleReportRootFile = ".vitehub/bundle-root.json"

/** Finds the last build's report root without loading its configuration. */
export function readBundleReportRoot(root: string): string | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(root, bundleReportRootFile), "utf8"))
    return typeof value === "string" && value ? resolve(root, value) : undefined
  }
  catch {
    return undefined
  }
}

/** Relative paths keep the build reports usable when a checkout moves. */
export function writeBundleReportRoot(root: string, reportRoot: string): void {
  const file = join(root, bundleReportRootFile)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(relative(root, reportRoot) || ".")}\n`)
}

function isReport(value: unknown): value is BundleEnvironmentReport {
  return typeof value === "object" && value !== null && Reflect.get(value, "schemaVersion") === 1
    && typeof Reflect.get(value, "build") === "string" && typeof Reflect.get(value, "environment") === "string"
    && Array.isArray(Reflect.get(value, "chunks"))
}

/** Reads every environment report in `.vitehub/bundle/`. A file that is not a report is skipped. */
export function readEnvironmentReports(root: string): BundleEnvironmentReport[] {
  return readEnvironmentReportFolder(join(root, bundleReportDir))
}

/** Reads every environment report in `dir`, such as a copy of `.vitehub/bundle/`. */
export function readEnvironmentReportFolder(dir: string): BundleEnvironmentReport[] {
  let files: string[]
  try {
    files = readdirSync(dir).filter(file => file.endsWith(".json"))
  }
  catch {
    return []
  }
  return files.flatMap((file) => {
    try {
      const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"))
      return isReport(value) ? [value] : []
    }
    catch {
      return []
    }
  })
}

const bundleBuildFile = ".build"

interface BuildMarker {
  build: string
  files: string[]
}

function readBuildMarker(dir: string): BuildMarker | undefined {
  try {
    const lines = readFileSync(join(dir, bundleBuildFile), "utf8").split("\n").map(line => line.trim()).filter(Boolean)
    if (!lines.length) return undefined
    return { build: lines[0]!, files: lines.slice(1) }
  }
  catch {
    return undefined
  }
}

function writeBuildMarker(dir: string, build: string, files: readonly string[]): void {
  writeFileSync(join(dir, bundleBuildFile), `${[build, ...files].join("\n")}\n`)
}

/** Writes the report of one environment and removes the reports of older builds. */
export function writeEnvironmentReport(root: string, report: BundleEnvironmentReport): void {
  const dir = join(root, bundleReportDir)
  mkdirSync(dir, { recursive: true })
  const fileName = `${report.environment}.json`
  const marker = readBuildMarker(dir)
  if (marker && marker.build === report.build) {
    writeFileSync(join(dir, fileName), `${JSON.stringify(report)}\n`)
    if (!marker.files.includes(fileName)) writeBuildMarker(dir, report.build, [...marker.files, fileName])
    return
  }
  const tracked = new Set(marker?.files ?? [])
  for (const oldFile of tracked) rmSync(join(dir, oldFile), { force: true })
  let existingFiles: string[] = []
  try {
    existingFiles = readdirSync(dir).filter(file => file.endsWith(".json") && !tracked.has(file))
  }
  catch {
    existingFiles = []
  }
  const keptFiles = new Set<string>([fileName])
  for (const file of existingFiles) {
    try {
      const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"))
      if (!isReport(value)) continue
      if (value.build !== report.build) rmSync(join(dir, file), { force: true })
      else keptFiles.add(file)
    }
    catch {
      continue
    }
  }
  writeFileSync(join(dir, fileName), `${JSON.stringify(report)}\n`)
  writeBuildMarker(dir, report.build, [...keptFiles])
}
