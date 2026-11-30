import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Plugin } from "vite";

import { consoleContributedSectionIcons } from "./contributions";

const virtualId = "virtual:vitehub-console-icons";
const consoleSource = import.meta.dirname;
const lucideName = /\bi-lucide-([a-z0-9]+(?:-[a-z0-9]+)*)\b/g;

interface IconSet {
  aliases?: Record<string, { parent: string }>;
  height?: number;
  icons: Record<string, { body: string, height?: number, width?: number }>;
  width?: number;
}

/** The Lucide names that the Console sources and the contributed sections use, without the `i-lucide-` prefix. */
export function consoleLucideNames(): string[] {
  const names = new Set<string>();
  const files = globSync("**/*.{js,ts,vue}", { cwd: consoleSource, exclude: name => name === "node_modules" || /\.test\.[jt]s$/.test(name) });
  const sources = [...files.map(file => readFileSync(resolve(consoleSource, file), "utf8")), ...consoleContributedSectionIcons];
  for (const source of sources) {
    for (const match of source.matchAll(lucideName)) names.add(match[1]!);
  }
  return [...names].sort();
}

/**
 * Bundles the Lucide icons of the Console sources, so the first paint draws them with no request: the Console CSP
 * blocks the Iconify API, and `deferLucideIcons()` loads the full set only after the first render. Contributed sections
 * declare their icons in owner packages, so their names come from the section registry.
 *
 * `client/main.js` imports `virtual:vitehub-console-icons`, which adds the icons to Iconify.
 */
export function consoleIcons(): Plugin {
  return {
    name: "vitehub-console-icons",
    resolveId: { filter: { id: /^virtual:vitehub-console-icons$/ }, handler: () => `\0${virtualId}` },
    load: {
      filter: { id: /^\0virtual:vitehub-console-icons$/ },
      handler() {
        const require = createRequire(import.meta.url);
        const set = JSON.parse(readFileSync(require.resolve("@iconify-json/lucide/icons.json"), "utf8")) as IconSet;
        const icons: IconSet["icons"] = {};
        const aliases: Record<string, { parent: string }> = {};
        for (const name of consoleLucideNames()) {
          // A match can be the prefix of a name built at runtime, such as `i-lucide-${name}`. Only real icons go in.
          if (set.icons[name]) icons[name] = set.icons[name];
          const parent = set.aliases?.[name]?.parent;
          if (parent && set.icons[parent]) {
            icons[parent] = set.icons[parent];
            aliases[name] = { parent };
          }
        }
        const collection = { prefix: "lucide", icons, aliases, width: set.width, height: set.height };
        return `import { addCollection } from "@iconify/vue";\naddCollection(${JSON.stringify(collection)});\n`;
      },
    },
  };
}
