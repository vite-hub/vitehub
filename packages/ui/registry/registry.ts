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
  portDependencies?: Partial<Record<Port, string[]>>;
  registryDependencies?: string[];
  files?: RegistryFile[];
  cssVars?: Partial<CssVars>;
  config?: { registries?: Record<string, string>; [key: string]: unknown };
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

const registryValidator = new Validator(registrySchema as Schema, "7", false);
registryValidator.addSchema(registryItemSchema as Schema, "https://ui.shadcn.com/schema/registry-item.json");

function isRegistry(value: unknown): value is Registry {
  return registryValidator.validate(value).valid;
}

export const scope = "@vitehub";
const componentRoot = "components/vitehub";

export const frameworks = {
  vue: { cli: "shadcn-vue", schema: "https://shadcn-vue.com/schema/registry-item.json", implicit: ["vue"] },
  react: {
    cli: "shadcn",
    schema: "https://ui.shadcn.com/schema/registry-item.json",
    implicit: ["react", "react-dom"],
    base: "Start an app on ViteHub UI: `shadcn add https://vitehub.dev/r/react/base.json`. It adds the @vitehub registry, Lucide icons, the theme, and the core stylesheet.",
  },
  svelte: {
    cli: "shadcn-svelte",
    schema: "https://shadcn-svelte.com/schema/registry-item.json",
    implicit: ["svelte"],
    base: "Start an app on ViteHub UI: `shadcn-svelte add https://vitehub.dev/r/svelte/base.json`. It sets Lucide icons and adds the theme and the core stylesheet.",
  },
} as const;

export type Framework = keyof typeof frameworks;
export type Port = Exclude<Framework, "vue">;
export const ports: readonly Port[] = ["react", "svelte"];

const vueOnly = /(?:^|[/@-])vue(?:$|[/-])|\.vue$|^@vite-hub\/ui\/headless$/;
const sharedTypes = new Set(["registry:base", "registry:theme", "registry:file"]);

const companionFiles: Record<string, string[]> = {
  "filter-search": ["src/headless/choices-input.ts", "src/internal/choices-input-core.ts", "src/error-diagnostics.ts"],
  "hold-to-delete": ["src/motion/hold-to-delete.ts", "src/motion/helpers/tween.ts", "src/motion/helpers/visual-copy.ts"],
  "relative-time": ["src/headless/relative-time.ts", "src/internal/describe-time.ts", "src/internal/relative-now.ts", "src/internal/relative-time-core.ts", "src/error-diagnostics.ts"],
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

const requiredPeers = new Map([["comark-blocks", ["comark", "markshape"]], ["comark-ui", ["comark", "markshape"]]]);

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
const commentsCore = `${selfName}@>0.18.0 <1.0.0`;
const engineImports = new Set([`${selfName}/diffs`, `${selfName}/file-tree`, `${selfName}/highlight`, `${selfName}/markdown`, `${selfName}/editor`, `${selfName}/message-parts`]);
const coreImports = new Set([`${selfName}/diffs/core`, `${selfName}/editor/core`, `${selfName}/file-tree/core`, `${selfName}/highlight/core`, `${selfName}/markdown/core`, `${selfName}/markdown/string-core`]);
const uiRanges = ["^0.6.1", ">=0.6.2 <1.0.0", ">0.17.1 <1.0.0"];
const rangeThatFitsNextToCoreEntries = ">=0.6.1 <1.0.0";

export function dependenciesOf(item: string, contents: string[], versions: Record<string, string>, implicit: readonly string[] = frameworks.vue.implicit): { registry: string[]; packages: string[] } {
  const registry = new Set<string>();
  const packages = new Set<string>();
  let uiLevel = -1;
  const imports = contents.flatMap(importsOf);
  for (const specifier of imports) {
    if (specifier.startsWith("./")) continue;
    if (specifier.startsWith("../")) {
      const name = /^\.\.\/([\w-]+)(?:\/|$)/.exec(specifier)?.[1];
      if (!name || name === item) throw invariantError(`The registry item "${item}" imports "${specifier}". Import another item as "../<name>".`);
      registry.add(`${scope}/${name}`);
      continue;
    }
    if (specifier.startsWith("/") || /^[a-z]+:/.test(specifier)) throw invariantError(`The registry item "${item}" imports "${specifier}". Import a package or another item.`);
    const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0] ?? specifier;
    if (implicit.includes(name)) continue;
    if (name.startsWith("@ui-sdk/")) {
      const version = versions[name];
      if (!version || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) throw invariantError(`The registry item "${item}" imports ${name}, which ${name === "@ui-sdk/core" || name === "@ui-sdk/vue" ? "packages/ui" : "packages/ui/frameworks"}/package.json does not pin to an exact version.`);
      packages.add(`${name}@${version}`);
    }
    else if (name === selfName) {
      uiLevel = Math.max(uiLevel, coreImports.has(specifier) ? 2 : engineImports.has(specifier) ? 1 : 0);
    }
    else {
      packages.add(name === "comark-ui" ? `${name}@${versions["comark-ui"]}` : name);
      for (const peer of requiredPeers.get(name) ?? []) packages.add(peer);
    }
  }
  if (uiLevel >= 0) {
    if (imports.includes(`${selfName}/comments/core`) || registry.has(`${scope}/comments`)) packages.add(commentsCore);
    else packages.add(`${selfName}@${uiLevel === 0 && implicit !== frameworks.vue.implicit ? rangeThatFitsNextToCoreEntries : uiRanges[uiLevel]}`);
  }
  return { registry: [...registry].sort(), packages: [...packages].sort() };
}

function packageVersions(read: RegistrySource["read"], path: string): Record<string, string> {
  const manifest: unknown = JSON.parse(read(path));
  if (typeof manifest !== "object" || manifest === null) return {};
  const versions: Record<string, string> = {};
  for (const field of ["peerDependencies", "devDependencies", "dependencies"]) {
    const entries: unknown = Reflect.get(manifest, field);
    if (typeof entries !== "object" || entries === null) continue;
    for (const [name, version] of Object.entries(entries)) if (typeof version === "string") versions[name] = version;
  }
  return versions;
}

function portItem(item: RegistryItem, port: Port): Record<string, unknown> {
  const { extends: _extends, config, ...rest } = item;
  const { registries, ...settings } = config ?? {};
  const description = item.type !== "registry:base" ? item.description : port === "react" ? frameworks.react.base : frameworks.svelte.base;
  if (port === "react") {
    return { ...item, description, ...(registries ? { config: { ...settings, registries: Object.fromEntries(Object.entries(registries).map(([name, url]) => [name, url.replace("/r/", "/r/react/")])) } } : {}) };
  }
  return {
    ...rest,
    description,
    ...(config ? { config: settings } : {}),
    ...(item.cssVars || item.css ? { devDependencies: ["shadcn-svelte"] } : {}),
    ...(item.registryDependencies ? { registryDependencies: item.registryDependencies.map((dependency) => `./${dependency.slice(scope.length + 1)}.json`) } : {}),
    ...(item.files ? { files: item.files.map(({ path, target, ...file }) => ({ ...file, target: target ?? path.replace("components/", "") })) } : {}),
  };
}

export function registryItems({ list, read }: RegistrySource, framework: Framework = "vue"): { registry: Registry; items: RegistryItem[] } {
  const port = framework === "vue" ? undefined : framework;
  const flat = (source: string) => (port ? source.replace(`/${port}/`, "/") : source);
  const registry: unknown = JSON.parse(read("registry/registry.json"));
  if (!isRegistry(registry)) throw invariantError("registry/registry.json does not match the shadcn-vue registry schema.");
  const versions = { ...(port ? packageVersions(read, "frameworks/package.json") : {}), ...packageVersions(read, "package.json") };
  const tokens = read("../kit/src/styles/tokens.css");
  const layerOrder = /^@layer [\w, ]+;$/m.exec(read("registry/core/vitehub.css"))?.[0];
  if (!layerOrder) throw invariantError("registry/core/vitehub.css has no @layer order statement.");
  const items: RegistryItem[] = [];
  for (const item of registry.items) {
    const directory = `registry/${item.name}/`;
    const ported = port ? list(`${directory}${port}/`).sort().map((name) => `${directory}${port}/${name}`) : [];
    if (port && !ported.length && !sharedTypes.has(item.type)) continue;
    const companions = companionFiles[item.name] ?? [];
    const rootFiles = item.files ? [] : [...list(directory).sort().map((name) => `${directory}${name}`), ...companions];
    const forVue = (source: string) => source.endsWith(".vue") || importsOf(read(source)).some((specifier) => vueOnly.test(specifier));
    const vueCompanions = companions.filter(forVue);
    const needsVue = (source: string) => forVue(source) || importsOf(read(source)).some((specifier) => vueCompanions.includes(posix.normalize(posix.join(posix.dirname(source), specifier))));
    const sources = port ? [...rootFiles.filter((source) => !needsVue(source)), ...ported] : rootFiles;
    const portable = (target: string) => (port === "react" ? target.replace(/\.tsx?$/, "") : target);
    const componentFile = (source: string) => {
      let content = read(source);
      for (const specifier of importsOf(content).filter((value) => value.startsWith("."))) {
        const resolved = posix.normalize(posix.join(posix.dirname(source), specifier));
        const installed = companions.includes(resolved) ? `./${posix.basename(resolved)}` : installedImports[resolved];
        if (installed) content = content.replaceAll(`"${specifier}"`, `"${portable(installed)}"`);
        else if (companions.includes(source)) throw invariantError(`The registry companion "${source}" has no installed import for "${specifier}".`);
        else if (port) {
          if (resolved.startsWith(directory) && !sources.includes(resolved)) throw invariantError(`The ${port} item "${item.name}" ships "${source}", which imports "${specifier}". That file is for Vue only. Move the shared part to a file that imports no Vue package.`);
          const target = portable(posix.relative(posix.dirname(flat(source)), flat(resolved)));
          content = content.replaceAll(`"${specifier}"`, `"${target.startsWith(".") ? target : `./${target}`}"`);
        }
      }
      if (source.endsWith(".css") && content.includes("@layer") && !content.includes(layerOrder)) content = `${layerOrder}\n\n${content}`;
      return { path: `${componentRoot}/${item.name}/${posix.basename(source)}`, type: "registry:component", content };
    };
    const files: RegistryFile[] = item.files?.map((file) => ({ ...file, content: read(`registry/${file.path}`) })) ?? sources.map(componentFile);
    const twice = files.find((file, position) => files.findIndex((other) => other.path === file.path) !== position);
    if (twice) throw invariantError(`The ${framework} item "${item.name}" has two files that install to "${twice.path}". Rename one.`);
    const derived = dependenciesOf(item.name, files.filter((file) => !file.target).map((file) => file.content ?? ""), versions, frameworks[framework].implicit);
    const registryDependencies = [...new Set([...(item.registryDependencies ?? []), ...derived.registry])];
    const explicit = port ? [...(item.dependencies ?? []).filter((name) => !vueOnly.test(name)), ...(item.portDependencies?.[port] ?? [])] : (item.dependencies ?? []);
    const dependencies = new Set([...explicit, ...derived.packages]);
    if (port && item.name === "comments") {
      dependencies.delete(commentsCore);
      items.push({ name: "comments-core", type: "registry:lib", dependencies: [commentsCore] });
      if (port === "react") registryDependencies.unshift(`${scope}/comments-core`);
      else registryDependencies.push(`${scope}/comments-core`);
    }
    const { portDependencies: _portDependencies, ...published } = item;
    items.push({
      ...published,
      ...(dependencies.size ? { dependencies: [...dependencies] } : {}),
      ...(registryDependencies.length ? { registryDependencies } : {}),
      ...(item.type === "registry:theme" ? { cssVars: tokensToCssVars(tokens) } : {}),
      ...(files.length ? { files } : {}),
    });
  }
  for (const item of items) {
    const missing = item.registryDependencies?.find((dependency) => !items.some((other) => `${scope}/${other.name}` === dependency));
    if (port && missing) throw invariantError(`The ${port} item "${item.name}" needs ${missing}, which has no ${port} port. Add registry/${missing.slice(scope.length + 1)}/${port}/.`);
  }
  return { registry, items };
}

export function buildRegistry(source: RegistrySource, framework: Framework = "vue"): Record<string, string> {
  const port = framework === "vue" ? undefined : framework;
  const prefix = port ? `${port}/` : "";
  const { registry, items } = registryItems(source, framework);
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const shape = (item: RegistryItem) => (port ? portItem(item, port) : item);
  const out: Record<string, string> = {};
  for (const item of items) out[`${prefix}${item.name}.json`] = json({ $schema: frameworks[framework].schema, ...shape(item) });
  const index = items.map((item) => shape({ ...item, ...(item.files ? { files: item.files.map(({ content: _content, ...file }) => file) } : {}) }));
  out[`${prefix}registry.json`] = json({ ...registry, ...(port ? { $schema: frameworks[framework].schema.replace("registry-item", "registry") } : {}), items: index });
  return out;
}
