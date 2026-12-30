/*
 * Owns runtime SourceContext construction and source key listing, while re-exporting
 * pure source metadata normalizers from `./metadata.ts`.
 */
import { workspaceError } from "../core/errors.ts"
import { decodeFile, normalizeSafeWorkspacePath } from "../core/path.ts"
import { prepareWorkspaceSource } from "./preparation.ts"

import type {
  ReadFileOptions,
  ReadFileResult,
  SourceContext,
  SourceContextWorkspaceFiles,
  WorkspaceDefinition,
  WorkspaceSelectedScope,
  WorkspaceStore,
} from "../core/types.ts"
import type { WorkspaceSourceMetadata } from "./metadata.ts"

export {
  copyDefinedWorkspaceBindingOption,
  copyWorkspaceSourceMetadata,
  getWorkspaceSourceRequestDescriptor,
  getWorkspaceSourceRequestExecutor,
  isWorkspaceSourceRequestOnly,
  markWorkspaceSourceRequestDescriptor,
  markWorkspaceSourceRequestExecutor,
  normalizeWorkspaceSource,
  normalizeWorkspaceSourceMetadata,
  normalizeWorkspaceSources,
  normalizeWorkspaceSourcesMetadata,
  sourceMountContainsPath,
  sourceMountIntersectsPath,
  workspaceSourceGrantPaths,
  workspaceSourceRequestDescriptorPath,
} from "./metadata.ts"
export type { ResolvedWorkspaceSource, WorkspaceSourceMetadata } from "./metadata.ts"

export function createSourceContext(
  definition: WorkspaceDefinition,
  source?: { key: string, mountPath: string },
  store?: WorkspaceStore,
  options: { abortSignal?: AbortSignal, selectedWorkspaceScope?: WorkspaceSelectedScope } = {},
): SourceContext {
  return {
    signal: options.abortSignal,
    mountPath: source?.mountPath,
    rootDir: definition.rootDir || process.cwd(),
    selectedWorkspaceScope: options.selectedWorkspaceScope,
    source: source?.key,
    sourceRootDir: definition.sourceRootDir,
    workspace: definition.name,
    workspaceFiles: store ? createSourceContextWorkspaceFiles(store) : undefined,
  }
}

function createSourceContextWorkspaceFiles(store: WorkspaceStore): SourceContextWorkspaceFiles {
  async function readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>> {
    const workspacePath = normalizeSafeWorkspacePath(path)
    const file = await store.readFile(workspacePath)
    if (!file) throw workspaceError(`[vitehub] Workspace file does not exist: ${path}.`)
    return decodeFile(file.content, options)
  }

  async function stat(path: string) {
    return await store.stat(normalizeSafeWorkspacePath(path, { allowEmpty: true }))
  }

  return {
    readFile,
    stat,
    async exists(path) {
      return Boolean(await stat(path))
    },
  }
}

export async function listWorkspaceSourceKeys(definition: WorkspaceDefinition, source: Pick<WorkspaceSourceMetadata, "key" | "mountPath" | "source">): Promise<string[]> {
  const ctx = createSourceContext(definition, source)
  await prepareWorkspaceSource(source.source, ctx)
  return await source.source.getKeys(ctx)
}
