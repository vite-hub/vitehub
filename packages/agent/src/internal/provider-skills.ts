import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { invariantError } from "@vite-hub/internal/invariant"
import { cp, lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { dirname, join, posix, relative } from "node:path"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { providerHarnessProfile } from "./provider-profiles.ts"
import type { ProviderHarness } from "./provider-profiles.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

const skillRoots = [".agents/skills", ".codex/skills", ".claude/skills"] as const

/** True when the harness can receive a private Skills folder. A `private-home` harness needs the Home that a gateway gives it. */
export function canDeliverProviderSkills(provider: ProviderHarness, options: { privateHome: boolean }): boolean {
  const kind = providerHarnessProfile(provider).skills?.extra.kind
  return kind === "skill-root" || kind === "added-directory" || (kind === "private-home" && options.privateHome)
}

export function assertProviderSkillDelivery(provider: ProviderHarness, colocated: unknown, options: { privateHome: boolean }): void {
  const harness = providerHarnessProfile(provider)
  if (canDeliverProviderSkills(provider, options) || !isRuntimeRecord(colocated)) return
  for (const source of Object.values(colocated)) {
    if (!isRuntimeRecord(source) || typeof source.workspacePath !== "string") continue
    const path = posix.normalize(source.workspacePath)
    if (skillRoots.some(root => path.startsWith(`${root}/`))) {
      throw agentDiagnostics.AGENT_SKILL_DELIVERY_UNSUPPORTED({ provider: harness.displayName })
    }
  }
}

/** One Skill folder: a Workspace directory to link, or Agent-owned files to write. */
export type ProviderSkill = { directory: string } | { files: Map<string, string | Uint8Array> }

/** True when every segment from `root` to `path` is a real directory, not a symbolic link. */
export async function hasSafeProviderPath(root: string, path: string): Promise<boolean> {
  let current = root
  const rootEntry = await lstat(root).catch(() => undefined)
  if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink()) return false
  for (const segment of relative(root, path).split(/[\\/]/).filter(Boolean)) {
    current = join(current, segment)
    const entry = await lstat(current).catch(() => undefined)
    if (!entry?.isDirectory() || entry.isSymbolicLink()) return false
  }
  return true
}

async function skillDirectories(root: string, skillRoot: string): Promise<string[]> {
  const directory = join(root, skillRoot)
  if (!await hasSafeProviderPath(root, directory)) return []
  const skills: string[] = []
  for (const child of await readdir(directory, { withFileTypes: true })) {
    if (!child.isDirectory() || child.isSymbolicLink()) continue
    const manifest = await lstat(join(directory, child.name, "SKILL.md")).catch(() => undefined)
    if (manifest?.isFile() && !manifest.isSymbolicLink()) skills.push(child.name)
  }
  return skills
}

/**
 * Selects the Skills that the provider cannot read in its working directory.
 * These are Workspace Skills under another provider's root, Agent-owned Skills,
 * Skills of an outer Workspace root when the provider runs in a nested checkout,
 * and Skills inside mounted Sources, such as `<mount>/.agents/skills/<name>`.
 * Private-Home harnesses apply native discovery and precedence themselves. Other harnesses skip names that are already native in `cwd`.
 */
export async function selectProviderSkills(input: {
  colocated: unknown
  cwd: string
  provider: ProviderHarness
  /** True when the provider runs in a private Home that ViteHub creates, so a `private-home` harness can receive Skills. */
  privateHome?: boolean
  signal?: AbortSignal
  /** Mount paths of the Sources, relative to `workspaceRoot`, in declaration order. */
  sources?: readonly string[]
  workspaceRoot: string
}): Promise<Map<string, ProviderSkill>> {
  const profile = providerHarnessProfile(input.provider).skills
  if (!profile || !canDeliverProviderSkills(input.provider, { privateHome: input.privateHome ?? false })) return new Map()
  const colocated = Object.values(isRuntimeRecord(input.colocated) ? input.colocated : {})
  const native: readonly string[] = profile.workspace
  const nativeNames = new Set<string>()
  if (profile.extra.kind !== "private-home") {
    for (const skillRoot of native) {
      for (const name of await skillDirectories(input.cwd, skillRoot)) nativeNames.add(name)
    }
  }
  const skills = new Map<string, ProviderSkill>()
  const add = (name: string, skill: ProviderSkill) => {
    if (!nativeNames.has(name) && !skills.has(name)) skills.set(name, skill)
  }
  for (const skillRoot of skillRoots) {
    if (native.includes(skillRoot)) continue
    for (const name of await skillDirectories(input.cwd, skillRoot)) add(name, { directory: join(input.cwd, skillRoot, name) })
  }
  const owned = new Map<string, Map<string, string | Uint8Array>>()
  for (const source of colocated) {
    if (!isRuntimeRecord(source)
      || !(typeof source.content === "string" || source.content instanceof Uint8Array)
      || typeof source.workspacePath !== "string") continue
    const path = posix.normalize(source.workspacePath)
    const skillRoot = skillRoots.find(root => path.startsWith(`${root}/`))
    const [name, ...rest] = skillRoot ? path.slice(skillRoot.length + 1).split("/") : []
    if (!name || name === ".." || rest.includes("..")) {
      throw invariantError("discovery and agentWithSkills() put every colocated Skill under .agents/skills/<name>")
    }
    if (!rest.length) continue
    const files = owned.get(name) ?? new Map<string, string | Uint8Array>()
    files.set(rest.join("/"), source.content)
    owned.set(name, files)
  }
  const nested = input.workspaceRoot !== input.cwd
  if (nested || (profile.extra.kind === "private-home" && input.sources?.length)) {
    for (const skillRoot of skillRoots) {
      for (const name of await skillDirectories(input.workspaceRoot, skillRoot)) {
        const mounted = input.sources?.includes(`${skillRoot}/${name}`)
        if (mounted || (nested && !owned.has(name))) add(name, { directory: join(input.workspaceRoot, skillRoot, name) })
      }
    }
  }
  for (const [name, files] of owned) add(name, { files })
  const mountedSkills = await mapWithLimit(input.sources ?? [], 16, async (mount) => {
    input.signal?.throwIfAborted()
    const sourceRoot = join(input.workspaceRoot, mount)
    const found: { name: string, directory: string }[] = []
    if (!await hasSafeProviderPath(input.workspaceRoot, sourceRoot)) return found
    for (const skillRoot of skillRoots) {
      input.signal?.throwIfAborted()
      for (const name of await skillDirectories(sourceRoot, skillRoot)) found.push({ name, directory: join(sourceRoot, skillRoot, name) })
    }
    return found
  })
  input.signal?.throwIfAborted()
  for (const source of mountedSkills) {
    for (const { name, directory } of source) add(name, { directory })
  }
  return skills
}

/**
 * Writes the selected Skills to one private folder outside the checkout.
 * Codex loads `directory` as an extra skill root. Claude Code reads
 * `<directory>/.claude/skills` when `directory` is an `--add-dir` directory.
 * Gemini CLI, Antigravity and Kimi Code read the Skills folder of their private Home, so for them `directory` is that Home.
 * Returns the folder that the provider receives, or `undefined` when there are no Skills.
 */
export async function materializeProviderSkills(skills: Map<string, ProviderSkill>, provider: ProviderHarness, directory: string): Promise<string | undefined> {
  const extra = providerHarnessProfile(provider).skills?.extra
  if (!skills.size || !extra || extra.kind === "none") return
  const skillRoot = extra.kind === "skill-root" ? directory : join(directory, ...extra.root.split("/"))
  await mkdir(skillRoot, { mode: 0o700, recursive: true })
  const directories = new Set<string>()
  const writes: Array<{ content: string | Uint8Array, path: string }> = []
  const links: Array<{ directory: string, target: string }> = []
  for (const [name, skill] of skills) {
    const target = join(skillRoot, name)
    if ("files" in skill) {
      for (const [path, content] of skill.files) {
        const fullPath = join(target, path)
        const parent = dirname(fullPath)
        if (parent !== skillRoot) directories.add(parent)
        writes.push({ content, path: fullPath })
      }
      continue
    }
    links.push({ directory: skill.directory, target })
  }
  await mapWithLimit([...directories], 16, dir => mkdir(dir, { recursive: true }))
  await Promise.all([
    mapWithLimit(writes, 16, ({ content, path }) => writeFile(path, content)),
    mapWithLimit(links, 16, async ({ directory: source, target }) => {
      try {
        await symlink(source, target, "dir")
      }
      catch (error) {
        if (!isRuntimeRecord(error) || (error.code !== "EPERM" && error.code !== "EACCES")) throw error
        await cp(source, target, { recursive: true })
      }
    }),
  ])
  return directory
}

async function collectSkillFilePaths(directory: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(join(directory, prefix), { withFileTypes: true })
  const paths: string[] = []
  const nested: string[] = []
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) nested.push(path)
    else if (entry.isFile()) paths.push(path)
  }
  if (nested.length) {
    const children = await mapWithLimit(nested, 16, child => collectSkillFilePaths(directory, child))
    for (const childPaths of children) paths.push(...childPaths)
  }
  return paths
}

async function readSkillFiles(directory: string): Promise<Map<string, Uint8Array>> {
  const paths = await collectSkillFilePaths(directory)
  const entries = await mapWithLimit(paths, 16, async path => [path, await readFile(join(directory, path))] as const)
  return new Map(entries)
}

/** Adds the selected Skills to Sandbox Home under the one skill root that the provider reads. */
export async function addProviderSandboxSkills(skills: Map<string, ProviderSkill>, provider: ProviderHarness, files: Record<string, string | Uint8Array>): Promise<void> {
  const root = providerHarnessProfile(provider).skills?.home
  if (!root) return
  const directorySkills: Array<[string, string]> = []
  for (const [name, skill] of skills) {
    if ("directory" in skill) directorySkills.push([name, skill.directory])
  }
  const loaded = new Map(await mapWithLimit(directorySkills, 16, async ([name, directory]) => [name, await readSkillFiles(directory)] as const))
  for (const [name, skill] of skills) {
    const skillFiles = "files" in skill ? skill.files : loaded.get(name)!
    for (const [path, content] of skillFiles) files[`${root}/${name}/${path}`] ??= content
  }
}
