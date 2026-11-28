import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const registryDir = fileURLToPath(new URL("./", import.meta.url));
const sourceDir = fileURLToPath(new URL("../src/", import.meta.url));
const stub = "\0vitehub-registry-style";

/**
 * The npm package loads the stylesheet of each registry item from `styles.css`, and a registry item also imports the
 * core stylesheet, which a Nuxt UI app must not load. This plugin makes the CSS imports of the registry files empty,
 * for the package build and for an app that builds `@vite-hub/ui` from source.
 *
 * A registry item imports the engines of `@vite-hub/ui`, such as `@vite-hub/ui/motion`, from npm. Inside this package
 * those imports resolve to the source file of the entry, so the build and the tests use the code next to them.
 */
export function registrySourceStyles() {
  return {
    name: "vitehub-registry-source-styles",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      if (!importer?.startsWith(registryDir)) return;
      if (source.endsWith(".css")) return { id: stub, moduleSideEffects: false };
      const entry = /^@vite-hub\/ui\/([\w-]+)$/.exec(source)?.[1];
      if (entry && existsSync(`${sourceDir}${entry}.ts`)) return `${sourceDir}${entry}.ts`;
    },
    load(id: string) {
      if (id === stub) return "export {};";
    },
  };
}
