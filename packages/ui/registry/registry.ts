import { posix } from "node:path";
import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import { invariantError } from "@vite-hub/internal/invariant";
import registryItemSchema from "./schema/registry-item.json" with { type: "json" };
import registrySchema from "./schema/registry.json" with { type: "json" };

interface RegistryFile {
  path: string;
  type: string;
  target?: string;
  content?: string;
}

interface CssVars {
  theme: Record<string, string>;
  light: Record<string, string>;
  dark: Record<string, string>;
}

export interface RegistryItem {
  name: string;
  type: string;
  dependencies?: string[];
  registryDependencies?: string[];
  files?: RegistryFile[];
  cssVars?: Partial<CssVars>;
  [key: string]: unknown;
}

export interface Registry {
  name: string;
  homepage: string;
  items: RegistryItem[];
}

export interface RegistrySource {
  read: (path: string) => string;
  list: (directory: string) => string[];
}

const itemSchema = "https://shadcn-vue.com/schema/registry-item.json";
const registryValidator = new Validator(registrySchema as Schema, "7", false);
registryValidator.addSchema(registryItemSchema as Schema, "https://ui.shadcn.com/schema/registry-item.json");

function isRegistry(value: unknown): value is Registry {
  return registryValidator.validate(value).valid;
}

export const scope = "@vitehub";
const componentRoot = "components/vitehub";
const implicitPackages = new Set(["vue"]);

const companionFiles: Record<string, string[]> = {
  "filter-search": ["src/headless/choices-input.ts", "src/error-diagnostics.ts"],
  "hold-to-delete": ["src/motion/hold-to-delete.ts", "src/motion/helpers/tween.ts", "src/motion/helpers/visual-copy.ts"],
  "relative-time": ["src/headless/relative-time.ts", "src/internal/describe-time.ts", "src/internal/relative-now.ts", "src/error-diagnostics.ts"],
  chat: ["src/headless/message-scroller.ts", "src/internal/message-scroller-core.ts", "src/error-diagnostics.ts"],
  "tool-list": ["../internal/src/payload-text.ts"],
  "trace-run": ["../internal/src/payload-text.ts"],
  "tags-input": ["../kit/src/primitives/tags-input.ts"],
};

const installedImports: Record<string, string> = {
  "src/internal/announce.ts": "../core/announce.ts",
  "src/motion/layer.ts": "@vite-hub/ui/motion",
  "src/motion/reduced-motion.ts": "@vite-hub/ui/motion",
  "src/motion/registry.ts": "@vite-hub/ui/motion",
  "src/motion/spring.ts": "./frame.ts",
};

const themeTokens = new Set(["font-sans", "font-mono"]);

function declarations(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)].map(([, name = "", value = ""]) => [name, value.trim()]));
}

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw invariantError(`tokens.css has no ${selector} block.`);
  return css.slice(start, css.indexOf("\n}", start));
}

export function tokensToCssVars(css: string): CssVars {
  const root = declarations(block(css, ":root"));
  const dark = declarations(block(css, ':is(.dark, [data-theme="dark"])'));
  const pick = (vars: Record<string, string>, inTheme: boolean) =>
    Object.fromEntries(Object.entries(vars).filter(([name]) => themeTokens.has(name) === inTheme));
  return { theme: pick(root, true), light: pick(root, false), dark: pick(dark, false) };
}

export function importsOf(content: string): string[] {
  const specifiers = [
    ...content.matchAll(/^\s*import\s+(?:type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm),
    ...content.matchAll(/^\s*export\s+(?:type\s+)?[^"';]*?\s+from\s+["']([^"']+)["']/gm),
    ...content.matchAll(/^\s*@import\s+(?:url\()?["']([^"']+)["']/gm),
    ...content.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
  ].map(([, specifier = ""]) => specifier);
  return [...new Set(specifiers)];
}

const selfName = "@vite-hub/ui";
const engineImports = new Set([`${selfName}/diffs`, `${selfName}/file-tree`, `${selfName}/highlight`, `${selfName}/markdown`, `${selfName}/editor`, `${selfName}/message-parts`]);

export function dependenciesOf(item: string, contents: string[], versions: Record<string, string>): { registry: string[]; packages: string[] } {
  const registry = new Set<string>();
  const packages = new Set<string>();
  let uiRange: string | undefined;
  for (const specifier of contents.flatMap(importsOf)) {
    if (specifier.startsWith("./")) continue;
    if (specifier.startsWith("../")) {
      const name = /^\.\.\/([\w-]+)(?:\/|$)/.exec(specifier)?.[1];
      if (!name || name === item) throw invariantError(`The registry item "${item}" imports "${specifier}". Import another item as "../<name>".`);
      registry.add(`${scope}/${name}`);
      continue;
    }
    if (specifier.startsWith("/") || /^[a-z]+:/.test(specifier)) throw invariantError(`The registry item "${item}" imports "${specifier}". Import a package or another item.`);
    const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0] ?? specifier;
    if (implicitPackages.has(name)) continue;
    if (name.startsWith("@ui-sdk/")) {
      const version = versions[name];
      if (!version || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) throw invariantError(`The registry item "${item}" imports ${name}, which packages/ui/package.json does not pin to an exact version.`);
      packages.add(`${name}@${version}`);
    }
    else if (name === selfName) {
      if (engineImports.has(specifier)) uiRange = ">=0.6.2 <1.0.0";
      else uiRange ??= "^0.6.1";
    }
    else packages.add(name);
  }
  if (uiRange) packages.add(`${selfName}@${uiRange}`);
  return { registry: [...registry].sort(), packages: [...packages].sort() };
}

function packageVersions(read: RegistrySource["read"]): Record<string, string> {
  const manifest: unknown = JSON.parse(read("package.json"));
  if (typeof manifest !== "object" || manifest === null) return {};
  const versions: Record<string, string> = {};
  for (const field of ["peerDependencies", "devDependencies", "dependencies"]) {
    const entries: unknown = Reflect.get(manifest, field);
    if (typeof entries !== "object" || entries === null) continue;
    for (const [name, version] of Object.entries(entries)) if (typeof version === "string") versions[name] = version;
  }
  return versions;
}

export function buildRegistry({ list, read }: RegistrySource): Record<string, string> {
  const registry: unknown = JSON.parse(read("registry/registry.json"));
  if (!isRegistry(registry)) throw invariantError("registry/registry.json does not match the shadcn-vue registry schema.");
  const versions = packageVersions(read);
  const tokens = read("../kit/src/styles/tokens.css");
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const out: Record<string, string> = {};
  const index: RegistryItem[] = [];
  for (const item of registry.items) {
    const directory = `registry/${item.name}/`;
    const names = item.files ? [] : list(directory).sort();
    const companions = companionFiles[item.name] ?? [];
    const componentFile = (source: string) => {
      let content = read(source);
      for (const specifier of importsOf(content).filter((value) => value.startsWith("."))) {
        const resolved = posix.normalize(posix.join(posix.dirname(source), specifier));
        const installed = companions.includes(resolved) ? `./${posix.basename(resolved)}` : installedImports[resolved];
        if (installed) content = content.replaceAll(`"${specifier}"`, `"${installed}"`);
        else if (companions.includes(source)) throw invariantError(`The registry companion "${source}" has no installed import for "${specifier}".`);
      }
      return { path: `${componentRoot}/${item.name}/${posix.basename(source)}`, type: "registry:component", content };
    };
    const files: RegistryFile[] = item.files?.map((file) => ({ ...file, content: read(`registry/${file.path}`) }))
      ?? [...names.map((name) => `${directory}${name}`), ...companions].map(componentFile);
    const derived = dependenciesOf(item.name, files.filter((file) => !file.target).map((file) => file.content ?? ""), versions);
    const registryDependencies = [...new Set([...(item.registryDependencies ?? []), ...derived.registry])];
    const dependencies = [...new Set([...(item.dependencies ?? []), ...derived.packages])];
    const built: RegistryItem = {
      ...item,
      ...(dependencies.length ? { dependencies } : {}),
      ...(registryDependencies.length ? { registryDependencies } : {}),
      ...(item.type === "registry:theme" ? { cssVars: tokensToCssVars(tokens) } : {}),
      ...(files.length ? { files } : {}),
    };
    out[`${item.name}.json`] = json({ $schema: itemSchema, ...built });
    index.push({ ...built, ...(built.files ? { files: built.files.map(({ content: _content, ...file }) => file) } : {}) });
  }
  out["registry.json"] = json({ ...registry, items: index });
  return out;
}
