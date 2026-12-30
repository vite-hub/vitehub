/**
 * Builds starter files and lists the source paths that conflict with each starter.
 */
import type { FeatureStarter } from "./features.ts"

const sourceExtensions = ["ts", "mts", "js", "mjs", "cts", "cjs"] as const

export function sourceFiles(base: string): string[] {
  return sourceExtensions.map(extension => `${base}.${extension}`)
}

export function starter(dir: string, template: (name: string) => string, options: { defaultName?: string, suffix?: string, folder?: string } = {}): FeatureStarter {
  return {
    conflicts: name => [
      ...sourceFiles(`${dir}/${name}`).slice(1),
      ...(options.folder ? sourceFiles(`${dir}/${name}/${options.folder}`) : []),
      ...(options.suffix ? [...sourceFiles(`src/${name}.${options.suffix}`), ...sourceFiles(`${name}.${options.suffix}`)] : []),
    ],
    ...(options.defaultName ? { defaultName: options.defaultName } : {}),
    dir,
    file: name => `${dir}/${name}.ts`,
    template,
  }
}
