import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

interface IconSet {
  prefix: string;
  icons: Record<string, object>;
  aliases?: Record<string, { parent: string }>;
  width?: number;
  height?: number;
}

const repo = resolve(import.meta.dirname, "../../..");
const require = createRequire(import.meta.url);
const sourceFile = /\.(?:vue|ts|mjs|md|json|ya?ml)$/;

export function iconNamesIn(text: string, prefix: string): string[] {
  return Array.from(text.matchAll(new RegExp(`${prefix}[:-]([a-z0-9]+(?:-[a-z0-9]+)*)`, "g")), match => match[1]!);
}

export function iconSourceFiles(): string[] {
  const directories = [
    ...["app", "content", "modules", "server"].map(directory => join(repo, "docs", directory)),
    ...readdirSync(join(repo, "packages")).flatMap(name => ["src", "runtime"].map(directory => join(repo, "packages", name, directory))),
  ];
  return [
    join(repo, "docs/nuxt.config.ts"),
    ...directories.filter(directory => existsSync(directory)).flatMap(directory => readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && sourceFile.test(entry.name))
      .map(entry => join(entry.parentPath, entry.name))),
  ];
}

export function usedIconCollection(prefix: string, files = iconSourceFiles()): IconSet {
  const set: IconSet = JSON.parse(readFileSync(require.resolve(`@iconify-json/${prefix}/icons.json`), "utf8"));
  const used: Required<Pick<IconSet, "icons" | "aliases">> = { icons: {}, aliases: {} };
  for (const file of files) {
    for (let name of iconNamesIn(readFileSync(file, "utf8"), prefix)) {
      for (let alias = set.aliases?.[name]; alias; alias = set.aliases?.[name]) {
        used.aliases[name] = alias;
        name = alias.parent;
      }
      const icon = set.icons[name];
      if (icon) used.icons[name] = icon;
    }
  }
  return { prefix, width: set.width, height: set.height, ...used };
}
