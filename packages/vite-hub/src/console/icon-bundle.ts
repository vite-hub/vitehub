import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { invariant } from "@vite-hub/internal/invariant";
import type { Plugin } from "vite";

import { consoleContributedSectionIcons } from "./contributions";

const routeVirtualId = "virtual:vitehub-console-icons/routes";
const consoleSource = import.meta.dirname;
const lucideName = /\bi-lucide-([a-z0-9]+(?:-[a-z0-9]+)*)\b/g;
const staticRelativeImport = /^(?:import|export)\s+(?!type\s)(?:[^;"']*?\sfrom\s+)?["'](\.[^"']+)["']/gm;
const bootIconRoots = [
  "runtime/client/main.js",
  "runtime/components/console-account-sign-in.vue",
];

interface IconSet {
  aliases?: Record<string, { parent: string }>;
  height?: number;
  icons: Record<string, { body: string, height?: number, width?: number }>;
  width?: number;
}

function isIconSet(value: unknown): value is IconSet {
  if (typeof value !== "object" || value === null || !("icons" in value)) return false;
  return typeof value.icons === "object" && value.icons !== null;
}

function resolveConsoleSourceImport(importer: string, specifier: string): string | undefined {
  const base = resolve(dirname(importer), specifier);
  const candidates = [base, `${base}.ts`, `${base}.js`, `${base}.vue`, resolve(base, "index.ts")];
  for (const candidate of candidates) {
    if (candidate.startsWith(consoleSource) && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
}

function readCachedSource(file: string, cache: Map<string, string>): string {
  const cached = cache.get(file);
  if (cached !== undefined) return cached;
  const source = readFileSync(file, "utf8");
  cache.set(file, source);
  return source;
}

function collectBootSources(cache: Map<string, string>): string[] {
  const visited = new Map<string, string>();
  const walk = (file: string): void => {
    if (visited.has(file) || !existsSync(file)) return;
    const source = readCachedSource(file, cache);
    visited.set(file, source);
    for (const match of source.matchAll(staticRelativeImport)) {
      const target = resolveConsoleSourceImport(file, match[1]!);
      if (target) walk(target);
    }
  };
  for (const root of bootIconRoots) walk(resolve(consoleSource, root));
  return [...visited.keys()].sort().map(file => visited.get(file)!);
}

function extractLucideNames(sources: Iterable<string>): string[] {
  const names = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(lucideName)) names.add(match[1]!);
  }
  return [...names].sort();
}

function buildIconCollection(set: IconSet, names: readonly string[]) {
  const icons: IconSet["icons"] = {};
  const aliases: Record<string, { parent: string }> = {};
  for (const name of names) {
    const icon = Object.hasOwn(set.icons, name) ? set.icons[name] : undefined;
    if (icon) icons[name] = icon;
    const parent = set.aliases && Object.hasOwn(set.aliases, name) ? set.aliases[name]?.parent : undefined;
    const parentIcon = parent && Object.hasOwn(set.icons, parent) ? set.icons[parent] : undefined;
    if (parent && parentIcon) {
      icons[parent] = parentIcon;
      aliases[name] = { parent };
    }
  }
  return { prefix: "lucide", icons, aliases, width: set.width, height: set.height };
}

function bootLucideNamesWithCache(cache: Map<string, string>): string[] {
  return extractLucideNames(collectBootSources(cache));
}

function allLucideNamesWithCache(cache: Map<string, string>): string[] {
  const files = globSync("**/*.{js,ts,vue}", { cwd: consoleSource, exclude: name => name === "node_modules" || /\.test\.[jt]s$/.test(name) });
  return extractLucideNames([...files.map(file => readCachedSource(resolve(consoleSource, file), cache)), ...consoleContributedSectionIcons]);
}

function routeLucideNamesWithCache(cache: Map<string, string>): string[] {
  const boot = new Set(bootLucideNamesWithCache(cache));
  return allLucideNamesWithCache(cache).filter(name => !boot.has(name));
}

/** The Lucide names that the Console boot shell and sign-in gate use, without the `i-lucide-` prefix. */
export function consoleBootLucideNames(): string[] {
  return bootLucideNamesWithCache(new Map());
}

/** The Lucide names that the Console sources and the contributed sections use, without the `i-lucide-` prefix. */
export function consoleLucideNames(): string[] {
  return allLucideNamesWithCache(new Map());
}

/** The Lucide names that only lazy Console routes and contributed sections use, without the `i-lucide-` prefix. */
export function consoleRouteLucideNames(): string[] {
  return routeLucideNamesWithCache(new Map());
}

/**
 * Bundles the Lucide icons of the Console in two sets: the boot shell set for first paint, and the lazy route set
 * loaded on first miss by `deferLucideIcons()`. Contributed sections declare their icons in owner packages, so their
 * names come from the section registry.
 */
export function consoleIcons(): Plugin {
  let cachedSet: IconSet | undefined;
  const sourceCache = new Map<string, string>();
  const loadLucideSet = (): IconSet => {
    if (cachedSet) return cachedSet;
    const require = createRequire(import.meta.url);
    const set: unknown = JSON.parse(readFileSync(require.resolve("@iconify-json/lucide/icons.json"), "utf8"));
    invariant(isIconSet(set), "@iconify-json/lucide/icons.json has an `icons` object");
    cachedSet = set;
    return set;
  };
  return {
    name: "vitehub-console-icons",
    resolveId: {
      filter: { id: /^virtual:vitehub-console-icons(?:\/routes)?$/ },
      handler: id => `\0${id}`,
    },
    load: {
      filter: { id: /^\0virtual:vitehub-console-icons(?:\/routes)?$/ },
      handler(id) {
        const names = id === `\0${routeVirtualId}` ? routeLucideNamesWithCache(sourceCache) : bootLucideNamesWithCache(sourceCache);
        return `export default ${JSON.stringify(buildIconCollection(loadLucideSet(), names))};\n`;
      },
    },
  };
}
