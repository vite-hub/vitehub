import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const internal = resolve(root, "packages/ui/src/internal");
const cores = readdirSync(internal).filter(name => /^workspace-.*core\.ts$/.test(name)).map(name => resolve(internal, name));

const specifiers = (source: string) => [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)].map(match => match[1] ?? "");
const isVue = (specifier: string) => /^(?:vue|@vue\/.+|nuxt|#app|#imports)(?:\/|$)/.test(specifier) || /\.vue$|\/(?:vue|nuxt)$/.test(specifier);

function fileOf(specifier: string, from: string) {
  if (specifier.startsWith(".")) return resolve(dirname(from), specifier);
  const workspace = /^@vite-hub\/([^/]+)(?:\/(.+))?$/.exec(specifier);
  return workspace ? resolve(root, "packages", workspace[1] ?? "", "src", `${workspace[2] ?? "index"}.ts`) : undefined;
}

function importsReachedFrom(entry: string) {
  const seen = new Set<string>();
  const edges: string[] = [];
  const queue = [entry];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      edges.push(`${relative(root, file)} -> ${specifier}`);
      const next = fileOf(specifier, file);
      if (next && existsSync(next)) queue.push(next);
      else if (next) edges.push(`${relative(root, file)} -> ${specifier} (unresolved)`);
    }
  }
  return edges;
}

describe("workspace cores", () => {
  it("finds the cores", () => {
    expect(cores.map(file => relative(internal, file)).sort()).toEqual([
      "workspace-connect-core.ts",
      "workspace-core.ts",
      "workspace-parts-core.ts",
      "workspace-preview-core.ts",
      "workspace-render-core.ts",
      "workspace-shell-core.ts",
      "workspace-web-container-core.ts",
    ]);
  });

  it("knows a Vue import when it sees one", () => {
    expect(["vue", "vue/server-renderer", "@vue/reactivity", "./part.vue", "@vite-hub/web-container/vue", "nuxt/app"].filter(isVue)).toHaveLength(6);
    expect(["@vite-hub/web-container/connect", "./workspace-core.ts", "fflate", "vuetiful"].filter(isVue)).toEqual([]);
    expect(specifiers("import type { Ref } from \"vue\";\nexport { a } from './a.ts';\nconst b = import(\"./b.ts\");")).toEqual(["vue", "./a.ts", "./b.ts"]);
  });

  it.each(cores)("%s reaches no Vue code, directly or through its imports", (core) => {
    const edges = importsReachedFrom(core);
    expect(edges.filter(edge => edge.endsWith("(unresolved)"))).toEqual([]);
    expect(edges.filter(edge => isVue(edge.split(" -> ")[1] ?? ""))).toEqual([]);
  });
});
