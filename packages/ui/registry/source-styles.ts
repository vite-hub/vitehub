import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const registryDir = fileURLToPath(new URL("./", import.meta.url));
const sourceDir = fileURLToPath(new URL("../src/", import.meta.url));
const stub = "\0vitehub-registry-style";

export function registrySourceStyles() {
  return {
    name: "vitehub-registry-source-styles",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      if (!importer?.startsWith(registryDir)) return;
      if (source.endsWith(".css")) return { id: stub, moduleSideEffects: false };
      const entry = /^@vite-hub\/ui\/([\w-]+(?:\/core)?)$/.exec(source)?.[1]?.replace("/", "-");
      if (entry && existsSync(`${sourceDir}${entry}.ts`)) return `${sourceDir}${entry}.ts`;
    },
    load(id: string) {
      if (id === stub) return "export {};";
    },
  };
}
