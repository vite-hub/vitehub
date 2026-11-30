import { fileURLToPath } from "node:url";

const registryDir = fileURLToPath(new URL("./", import.meta.url));
const stub = "\0vitehub-registry-style";

export function registrySourceStyles() {
  return {
    name: "vitehub-registry-source-styles",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      if (source.endsWith(".css") && importer?.startsWith(registryDir)) return { id: stub, moduleSideEffects: false };
    },
    load(id: string) {
      if (id === stub) return "export {};";
    },
  };
}
