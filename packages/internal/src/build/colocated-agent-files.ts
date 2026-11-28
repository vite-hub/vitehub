import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

export function flatAgentProjectSourceRoot(handler: string, serverDir: string | undefined, projectRoot: string | undefined): string | undefined {
  if (!serverDir || !projectRoot) return
  const path = relative(resolve(serverDir, "agents"), handler)
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)) return resolve(projectRoot)
}

export function resolveColocatedAgentWorkspaceRoot(handler: string): string | undefined {
  const directory = join(dirname(handler), "workspace")
  return existsSync(directory) && statSync(directory).isDirectory() ? directory : undefined
}

export function resolveDiscoveredAgentSourceRoot(definition: { handler: string, sourceRootDir?: string }) {
  const colocatedRoot = resolveColocatedAgentWorkspaceRoot(definition.handler)
  return {
    sourceRootDir: colocatedRoot ?? definition.sourceRootDir ?? dirname(definition.handler),
    projectSourceRoot: !colocatedRoot && definition.sourceRootDir !== undefined,
  }
}

interface EncodedColocatedAgentFile {
  content: string
  encoding: "base64"
}

function isFolderAgentEntry(file: string): boolean {
  if (!/^(?:agent|index)\.(?:c|m)?[jt]s$/i.test(basename(file))) return false
  return !(basename(file).toLowerCase().startsWith("agent.")
    && basename(dirname(file)) === "agents"
    && basename(dirname(dirname(file))) === "server")
}

function colocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  if (!isFolderAgentEntry(handler)) return
  const root = join(dirname(handler), directoryName)
  return existsSync(root) ? root : undefined
}

export function resolveColocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  return root && statSync(root).isDirectory() ? root : undefined
}

export function readColocatedAgentFiles(
  handler: string,
  directoryName: string,
): Record<string, EncodedColocatedAgentFile> | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  if (!root) return
  const rootStats = statSync(root)
  if (!rootStats.isDirectory()) return

  const files: Record<string, EncodedColocatedAgentFile> = {}
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const file = join(directory, entry.name)
      const target = relative(root, file).replace(/\\/g, "/")
      if (entry.isDirectory()) {
        visit(file)
        continue
      }
      if (!entry.isFile()) continue

      const content = readFileSync(file)
      files[target] = {
        content: content.toString("base64"),
        encoding: "base64",
      }
    }
  }

  visit(root)
  return Object.keys(files).length ? files : undefined
}
