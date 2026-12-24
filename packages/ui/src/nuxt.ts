import {
  addComponent,
  createResolver,
  defineNuxtModule,
  runWithNuxtContext,
} from "@nuxt/kit";
import { icons as viteHubIcons } from "@vite-hub/icons";
import type { ViteHubUIIconOptions, ViteHubUIOptions } from "./config.ts";
import { componentNames } from "./component-names.ts";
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


/** The parts of a Nuxt instance that `addViteHubUIRuntime()` uses. */
export interface ViteHubUIRuntimeNuxt {
  options: {
    build: { transpile: Array<string | RegExp | ((context: never) => unknown)> };
    plugins: Array<string | { src: string }>;
  };
  hook: (name: "icon:clientBundleIcons", callback: (icons: Set<string>) => void) => unknown;
}

/**
 * Adds what the styled parts need at runtime in a Nuxt app: the plugin that gives them their icon names, their
 * icons in the `@nuxt/icon` client bundle, because `@nuxt/icon` does not scan dependencies. The plugin imports `#app`, which only Nuxt's bundler resolves, so the package is
 * transpiled: Node cannot load the plugin from `node_modules` during server rendering. The module calls it, and so does
 * `vite-hub/nuxt` when the app installed this package. It is safe to call twice.
 */
export function addViteHubUIRuntime(nuxt: ViteHubUIRuntimeNuxt): void {
  const plugin = createResolver(import.meta.url).resolve("./runtime/nuxt-plugin.js");
  if (!nuxt.options.plugins.some((entry) => (typeof entry === "string" ? entry : entry.src) === plugin)) nuxt.options.plugins.push(plugin);
  if (!nuxt.options.build.transpile.includes("@vite-hub/ui")) nuxt.options.build.transpile.push("@vite-hub/ui");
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
  const componentsFile = createResolver(import.meta.url).resolve("./index.js");
  // SAFETY: Callers pass the Nuxt instance that runs their module; `addComponent` only reads its options and hooks.
  runWithNuxtContext(nuxt as Parameters<typeof runWithNuxtContext>[0], () => {
    for (const name of componentNames)
      addComponent({ export: name, filePath: componentsFile, name: `${prefix}${name}` });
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
