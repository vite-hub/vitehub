import {
  addComponent,
  createResolver,
  defineNuxtModule,
  normalizeModuleTranspilePath,
  runWithNuxtContext,
} from "@nuxt/kit";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { icons as viteHubIcons } from "@vite-hub/icons";
import type { ViteHubUIIconOptions, ViteHubUIOptions } from "./config.ts";
import { componentParts } from "./component-names.ts";
import { viteHubUIIcons } from "./icons.ts";
import { katexWoff2Plugin, katexWoff2PluginName } from "./internal/katex-woff2.ts";

export interface ViteHubUINuxtOptions extends Omit<ViteHubUIOptions, "iconComponent" | "icons"> {
  /** Prefix for auto-imported component names, for example `Vh` registers `VhTrace`. Use it when the app has its own `Message` or `Trace`. */
  prefix?: string;
}

export interface ViteHubUINuxtModule {
  (inlineOptions: ViteHubUINuxtOptions, nuxt: never): unknown;
  getMeta?: () => Promise<Record<string, unknown>>;
}

declare module "@nuxt/schema" {
  interface AppConfigInput {
    viteHubUI?: { icons?: ViteHubUIIconOptions };
  }
}


/** The subset of `nuxt.options.vite` that `addViteHubUIRuntime()` configures. */
export interface ViteHubUIRuntimeVite {
  build?: {
    rolldownOptions?: {
      experimental?: {
        lazyBarrel?: boolean;
      };
    };
  };
  optimizeDeps?: { include?: string[] };
  plugins?: unknown[];
}

/** The parts of a Nuxt instance that `addViteHubUIRuntime()` uses. */
export interface ViteHubUIRuntimeNuxt {
  options: {
    build: { transpile: Array<string | RegExp | ((context: never) => unknown)> };
    plugins: Array<string | { src: string }>;
    vite?: ViteHubUIRuntimeVite;
  };
  hook: (name: "icon:clientBundleIcons", callback: (icons: Set<string>) => void) => unknown;
}

function hasPluginNamed(plugins: readonly unknown[], name: string): boolean {
  for (const entry of plugins) {
    if (Array.isArray(entry)) {
      if (hasPluginNamed(entry, name)) return true;
    } else if (entry && typeof entry === "object" && "name" in entry && entry.name === name) {
      return true;
    }
  }
  return false;
}

const editorDependencies = [
  "@tiptap/core",
  "@tiptap/extension-drag-handle-vue-3",
  "@tiptap/extension-image",
  "@tiptap/extension-list",
  "@tiptap/extension-table",
  "@tiptap/pm/model",
  "@tiptap/pm/state",
  "@tiptap/pm/transform",
  "@tiptap/pm/view",
  "@tiptap/starter-kit",
  "@tiptap/vue-3",
  "@tiptap/vue-3/menus",
];

function isOptionalPeerInstalled(id: string): boolean {
  const packageName = id.split("/").slice(0, 2).join("/");
  for (let directory = dirname(fileURLToPath(import.meta.url)); ; directory = dirname(directory)) {
    if (existsSync(join(directory, "node_modules", packageName, "package.json"))) return true;
    if (dirname(directory) === directory) return false;
  }
}

function shareOneProseMirrorWithApp(vite: ViteHubUIRuntimeVite): void {
  const include = ((vite.optimizeDeps ??= {}).include ??= []);
  for (const id of editorDependencies) {
    const entry = `@vite-hub/ui > ${id}`;
    if (!include.includes(entry) && isOptionalPeerInstalled(id)) include.push(entry);
  }
}

function configureViteHubUIVite(vite: ViteHubUIRuntimeVite): void {
  const build = (vite.build ??= {});
  const rolldownOptions = (build.rolldownOptions ??= {});
  const experimental = (rolldownOptions.experimental ??= {});
  experimental.lazyBarrel ??= true;
  const plugins = (vite.plugins ??= []);
  if (!hasPluginNamed(plugins, katexWoff2PluginName)) plugins.push(katexWoff2Plugin());
  shareOneProseMirrorWithApp(vite);
}

/**
 * Adds what the styled parts need at runtime in a Nuxt app: the plugin that gives them their icon names, their
 * icons in the `@nuxt/icon` client bundle, because `@nuxt/icon` does not scan dependencies. Only Nuxt can resolve
 * the plugin’s `#app` import during server rendering, so Nuxt transpiles the runtime directory. Both this module
 * and `vite-hub/nuxt` can call this function. It is safe to call twice.
 */
export function addViteHubUIRuntime(nuxt: ViteHubUIRuntimeNuxt): void {
  const resolver = createResolver(import.meta.url);
  const runtime = resolver.resolve("./runtime");
  const plugin = resolver.resolve("./runtime/nuxt-plugin.js");
  if (!nuxt.options.plugins.some((entry) => (typeof entry === "string" ? entry : entry.src) === plugin)) nuxt.options.plugins.push(plugin);
  if (!nuxt.options.build.transpile.includes(runtime)) nuxt.options.build.transpile.push(runtime);
  if (nuxt.options.vite) configureViteHubUIVite(nuxt.options.vite);
  nuxt.hook("icon:clientBundleIcons", (icons) => {
    for (const icon of viteHubUIIcons) icons.add(icon);
  });
}

export { viteHubUIIcons };

const registeredComponentPrefixes = new WeakMap<object, Set<string>>();

/**
 * Auto-imports the public components in a Nuxt app, with an optional name prefix. The module calls it, and so does
 * `vite-hub/nuxt` when the app installed this package and Nuxt UI. It registers each prefix once per Nuxt instance.
 * Nuxt only bundles a component that a template uses, so an app that renders none pays nothing.
 */
export function addViteHubUIComponents(nuxt: object, prefix = ""): void {
  const prefixes = registeredComponentPrefixes.get(nuxt) ?? new Set<string>();
  if (prefixes.has(prefix)) return;
  prefixes.add(prefix);
  registeredComponentPrefixes.set(nuxt, prefixes);
  const resolver = createResolver(import.meta.url);
  // SAFETY: Callers pass the Nuxt instance that runs their module; `addComponent` only reads its options and hooks.
  runWithNuxtContext(nuxt as Parameters<typeof runWithNuxtContext>[0], () => {
    for (const [part, names] of Object.entries(componentParts)) {
      const filePath = resolver.resolve(`./parts/components/${part}.js`);
      for (const name of names)
        addComponent({ export: name, filePath, name: `${prefix}${name}` });
    }
  });
}

export const viteHubUIIconDependencies = {
  "@nuxt/icon": { optional: true, defaults: { customCollections: [viteHubIcons] } },
};

const viteHubUINuxtModule: ViteHubUINuxtModule = defineNuxtModule<ViteHubUINuxtOptions>({
  meta: { configKey: "viteHubUI", name: "@vite-hub/ui" },
  defaults: {},
  moduleDependencies: viteHubUIIconDependencies,
  async setup({ prefix = "", ...options }, nuxt) {
    const resolver = createResolver(import.meta.url);
    nuxt.options.css.push(resolver.resolve("./styles.css"));
    nuxt.options.runtimeConfig.public.viteHubUI = options;
    nuxt.options.vite ??= {};
    addViteHubUIRuntime(nuxt);
    addViteHubUIComponents(nuxt, prefix);
    const { transpile } = nuxt.options.build;
    const index = transpile.length;
    nuxt.hooks.hookOnce("module:done", ({ name, path }) => {
      if (name !== "@vite-hub/ui" || !path) return;
      const root = normalizeModuleTranspilePath(resolver.resolve(".."));
      if (transpile[index] !== root) return;
      const modulePath = normalizeModuleTranspilePath(path);
      const matchModuleOnly = new RegExp(`^${RegExp.escape(modulePath)}$`);
      transpile[index] = matchModuleOnly;
    });
  },
});

export default viteHubUINuxtModule;
