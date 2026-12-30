import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cores = [
  "src/comments-core.ts",
  "src/internal/comment-thread-core.ts",
  "src/internal/message-scroller-core.ts",
  "src/internal/markdown-code-core.ts",
  "src/internal/markdown-core.ts",
  "src/internal/markdown-string-core.ts",
  "src/internal/markdown-math.ts",
  "registry/chat/activity.ts",
  "registry/chat-app/demo.ts",
  "registry/trace-run/format.ts",
];

const specifiers = (source: string) => [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)].map(match => match[1] ?? "");
const isFramework = (specifier: string) => /(?:^|\/)(?:vue|react|react-dom|svelte|nuxt)(?:\/|$)/.test(specifier) || /^(?:@vue\/|#app|#imports)/.test(specifier) || /\.(?:vue|svelte|tsx)$/.test(specifier);

function importsReachedFrom(entry: string) {
  const seen = new Set<string>();
  const edges: string[] = [];
  const queue = [resolve(root, entry)];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      edges.push(`${relative(root, file)} -> ${specifier}`);
      if (!specifier.startsWith(".")) continue;
      const next = resolve(dirname(file), specifier);
      if (existsSync(next)) queue.push(next);
      else edges.push(`${relative(root, file)} -> ${specifier} (unresolved)`);
    }
  }
  return edges;
}

describe("chat and markdown cores", () => {
  it("knows a framework import when it sees one", () => {
    expect(["vue", "vue/server-renderer", "@vue/reactivity", "./Part.vue", "@comark/vue", "@comark/vue/plugins/alert", "comark-ui/vue/lazy", "react", "@comark/react", "svelte/store", "./Part.svelte", "./part.tsx"].filter(specifier => !isFramework(specifier))).toEqual([]);
    expect(["comark", "comark/plugins/alert", "comark-ui", "katex", "./markdown-core.ts", "vuetiful", "ai"].filter(isFramework)).toEqual([]);
    expect(specifiers("import type { Ref } from \"vue\";\nexport { a } from './a.ts';\nconst b = import(\"./b.ts\");")).toEqual(["vue", "./a.ts", "./b.ts"]);
  });

  it.each(cores)("%s reaches no framework code, directly or through its imports", (core) => {
    const edges = importsReachedFrom(core);
    expect(edges.filter(edge => edge.endsWith("(unresolved)"))).toEqual([]);
    expect(edges.filter(edge => isFramework(edge.split(" -> ")[1] ?? ""))).toEqual([]);
  });
});
