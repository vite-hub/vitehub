import {
  addComponent,
  createResolver,
  defineNuxtModule,
  runWithNuxtContext,
} from "@nuxt/kit";
import { createRequire } from "node:module";
import { icons as viteHubIcons } from "@vite-hub/icons";
import type { ViteHubUIIconOptions, ViteHubUIOptions } from "./config.ts";
import { componentParts } from "./component-names.ts";
import { viteHubUIIcons } from "./icons.ts";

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

type ViteAliasOptions = readonly { find: string | RegExp; replacement: string }[] | { [find: string]: string };

/** The parts of a Nuxt instance that `addViteHubUIRuntime()` uses. */
export interface ViteHubUIRuntimeNuxt {
  options: {
    build: { transpile: Array<string | RegExp | ((context: never) => unknown)> };
    plugins: Array<string | { src: string }>;
    vite: { resolve?: { alias?: ViteAliasOptions } };
  };
  hook: (name: "icon:clientBundleIcons", callback: (icons: Set<string>) => void) => unknown;
}

/**
 * Adds what the styled parts need at runtime in a Nuxt app: the plugin that gives them their icon names, their
 * icons in the `@nuxt/icon` client bundle, because `@nuxt/icon` does not scan dependencies, and Shiki's WebAssembly as a
 * module the server build can bundle. The plugin imports `#app`, which only Nuxt's bundler resolves, so its runtime
 * directory is transpiled: Node cannot load the plugin from `node_modules` during server rendering. The module calls it,
 * and so does `vite-hub/nuxt` when the app installed this package. It is safe to call twice.
 */
export function addViteHubUIRuntime(nuxt: ViteHubUIRuntimeNuxt): void {
  const resolver = createResolver(import.meta.url);
  const runtime = resolver.resolve("./runtime");
  const plugin = resolver.resolve("./runtime/nuxt-plugin.js");
  if (!nuxt.options.plugins.some((entry) => (typeof entry === "string" ? entry : entry.src) === plugin)) nuxt.options.plugins.push(plugin);
  if (!nuxt.options.build.transpile.includes(runtime)) nuxt.options.build.transpile.push(runtime);
  nuxt.hook("icon:clientBundleIcons", (icons) => {
    for (const icon of viteHubUIIcons) icons.add(icon);
  });
  inlineShikiWasm(nuxt.options.vite);
}

function inlineShikiWasm(vite: ViteHubUIRuntimeNuxt["options"]["vite"]): void {
  const shiki = createRequire(import.meta.url).resolve("shiki/package.json");
  const wasm = createRequire(shiki).resolve("@shikijs/engine-oniguruma/wasm-inlined");
  const resolve = (vite.resolve ??= {});
  const alias = resolve.alias ?? [];
  if (!Array.isArray(alias)) {
    resolve.alias = { "shiki/wasm": wasm, ...alias };
    return;
  }
  if (!alias.some(({ find }) => find === "shiki/wasm")) resolve.alias = [...alias, { find: "shiki/wasm", replacement: wasm }];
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
    addViteHubUIRuntime(nuxt);
    addViteHubUIComponents(nuxt, prefix);
  },
});

export default viteHubUINuxtModule;
