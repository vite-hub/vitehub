/*
 * Placeholder expansion and path containment for plugin subprocess configuration (Agent Plugins specification,
 * sections 4.1, 7.2.1 and 9.2).
 *
 * Expansion replaces `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` once, only in the fields that the specification names:
 * `args`, `env` values and `cwd` of a stdio server, and `args` of a hook handler. `command` is never expanded.
 * The containment checks here are lexical. A caller that has a filesystem passes its `realpath` to
 * `resolveContainedPath`, which then also rejects a link that leaves the base directory.
 */
import { posix, resolve } from "node:path"

import { isPathInside } from "../paths.ts"

export interface PluginDirectories {
  /** Absolute path of the plugin root. */
  root: string
  /** Absolute path of the data directory of the installed plugin. */
  data: string
}

/** Replace each `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` once. Other placeholder-like text and the replacements stay literal. */
export function expandPluginPlaceholders(text: string, directories: PluginDirectories): string {
  return text.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_match, name: string) => name === "ROOT" ? directories.root : directories.data)
}

/** Whether a relative path stays below the directory that it is resolved against, for any such directory. */
export function isLexicallyContained(relativePath: string): boolean {
  return isPathInside("/base", posix.resolve("/base", relativePath))
}

/** The directory that a stdio `cwd` value is rooted in and the rest of the path, or `undefined` for another form. */
export function stdioCwdForm(cwd: string): { base: keyof PluginDirectories, rest: string } | undefined {
  if (cwd.startsWith("./")) return { base: "root", rest: cwd.slice(2) }
  const [, name, rest] = /^\$\{PLUGIN_(ROOT|DATA)\}(?:\/(.*))?$/s.exec(cwd) ?? []
  return name ? { base: name === "ROOT" ? "root" : "data", rest: rest ?? "" } : undefined
}

export interface ContainedPath {
  /** The directory that the path must stay in. */
  base: string
  /** The absolute path, before links are resolved. */
  path: string
}

/**
 * The working directory of a stdio server after expansion: the plugin root when `cwd` is omitted. Returns `undefined`
 * when the value has another form than section 7.2.1 allows or leaves its base directory lexically.
 */
export function resolveStdioCwd(cwd: string | undefined, directories: PluginDirectories): ContainedPath | undefined {
  if (cwd === undefined) return { base: directories.root, path: directories.root }
  const form = stdioCwdForm(cwd)
  if (!form) return
  const base = directories[form.base]
  const path = resolve(base, `./${expandPluginPlaceholders(form.rest, directories)}`)
  return isPathInside(base, path) ? { base, path } : undefined
}

/** The absolute path of a plugin-relative `./` value, or `undefined` when it leaves the plugin root lexically. */
export function resolvePluginRelativePath(value: string, root: string): ContainedPath | undefined {
  const path = resolve(root, value)
  return value.startsWith("./") && isPathInside(root, path) ? { base: root, path } : undefined
}

export type PluginRealpath = (path: string) => string | Promise<string>

/**
 * Resolve links with the `realpath` of the caller and return the resolved path, or `undefined` when it is outside the
 * resolved base directory. `realpath` rejects for a path that does not exist, and so does this function.
 */
export async function resolveContainedPath(contained: ContainedPath, realpath: PluginRealpath): Promise<string | undefined> {
  const [base, path] = await Promise.all([realpath(contained.base), realpath(contained.path)])
  return isPathInside(base, path) ? path : undefined
}

/** The `args`, `env` values and `cwd` of a stdio server with placeholders expanded. `cwd` is `undefined` when invalid. */
export function expandStdioServer(server: { args?: string[], env?: Record<string, string>, cwd?: string }, directories: PluginDirectories): { args: string[], env: Record<string, string>, cwd: ContainedPath | undefined } {
  return {
    args: expandPluginArgs(server.args, directories),
    env: Object.fromEntries(Object.entries(server.env ?? {}).map(([name, value]) => [name, expandPluginPlaceholders(value, directories)])),
    cwd: resolveStdioCwd(server.cwd, directories),
  }
}

/** The `args` of a stdio server or a hook handler with placeholders expanded. */
export function expandPluginArgs(args: readonly string[] | undefined, directories: PluginDirectories): string[] {
  return (args ?? []).map(argument => expandPluginPlaceholders(argument, directories))
}
