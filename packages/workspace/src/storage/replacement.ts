import { workspaceError } from "../core/errors.ts"
import { assertPublicFileMetadata } from "../core/file-metadata.ts"
import { normalizeWorkspacePath } from "../core/path.ts"

import type { WorkspaceFile, WorkspaceStat, WorkspaceWriteInput } from "../core/types.ts"
import type { WorkspaceWritePolicy } from "../core/rules.ts"

export const replaceStorePath = Symbol.for("vitehub.workspace.replace-path")

export interface WorkspaceReplacement {
  path: string
  directories: readonly string[]
  files: readonly WorkspaceFile[]
  removeTree: boolean
}

export type ReplaceWorkspacePath = (replacement: WorkspaceReplacement, check?: () => Promise<void>) => Promise<void>

const replacements = new WeakMap<object, ReplaceWorkspacePath>()

export function attachWorkspaceReplacement(owner: object, replace: ReplaceWorkspacePath): void {
  replacements.set(owner, replace)
}

export function getWorkspaceReplacement(owner: object): ReplaceWorkspacePath | undefined {
  return replacements.get(owner)
}

export function requireWorkspaceReplacement(owner: object): ReplaceWorkspacePath {
  const replace = getWorkspaceReplacement(owner)
  if (!replace) throw workspaceError("[vitehub] This Workspace does not support safe path replacement.")
  return replace
}

export function prepareWorkspaceReplacement(context: {
  name: string
  policy: WorkspaceWritePolicy
  stat(path: string): Promise<WorkspaceStat | undefined>
  grant(path: string): Promise<unknown>
  check(path: string): Promise<void>
}, replace: ReplaceWorkspacePath): ReplaceWorkspacePath {
  return async (replacement, check) => {
    const prepared: WorkspaceWriteInput[] = []
    async function prepare(input: Omit<WorkspaceWriteInput, "workspace" | "previous" | "rule">) {
      await context.grant(input.path)
      const path = normalizeWorkspacePath(input.path)
      const previous = !replacement.removeTree || input.operation === "rm" ? await context.stat(path) : undefined
      const next = await context.policy.before({ ...input, path, workspace: context.name, previous })
      prepared.push(next)
      if (next.path !== path) throw workspaceError(`[vitehub] Workspace validator cannot rewrite preserved path: ${path} -> ${next.path}.`)
      await context.grant(path)
      return next
    }

    try {
      if (replacement.removeTree) await prepare({ operation: "rm", path: replacement.path })
      for (const path of replacement.directories) await prepare({ operation: "mkdir", path })
      const files = []
      for (const file of replacement.files) {
        const next = await prepare({ ...file, metadata: assertPublicFileMetadata(file.path, file.metadata), operation: "writeFile" })
        files.push({ path: next.path, content: next.content ?? file.content, mediaType: next.mediaType, metadata: assertPublicFileMetadata(next.path, next.metadata) })
      }
      await replace({ ...replacement, files }, async () => {
        await check?.()
        for (const input of prepared) await context.check(input.path)
      })
    }
    catch (error) {
      for (const input of prepared) await context.policy.error(input, error)
      throw error
    }
    for (const input of prepared) await context.policy.after(input)
  }
}

export function replacementRecoveryError(path: string, error: unknown, failures: unknown[]): Error {
  return workspaceError(`[vitehub] Workspace copy failed and could not restore the destination: ${path}.`, { cause: new AggregateError([error, ...failures]) })
}
