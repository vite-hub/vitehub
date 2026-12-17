import { readFileSync } from "node:fs"

export async function readPackageVersion(): Promise<string> {
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8")
  const version = /"version"\s*:\s*"([^"\\]+)"/u.exec(manifest)?.[1]
  if (!version) {
    const { cliErrorDiagnostics } = await import("./error-diagnostics.ts")
    throw cliErrorDiagnostics.CLI_R0002({ message: "[vitehub] The installed @vite-hub/cli package manifest has no valid version." })
  }
  return version
}
