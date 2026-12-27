import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { invariant } from "@vite-hub/internal/invariant";
import * as v from "valibot";
import { normalizePath, type Plugin } from "vite";

import { filledIcons, iconShapes } from "../internal/icon-shapes.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, "..");
const registry = resolve(source, "..", "registry");
const sourcePrefix = `${normalizePath(source)}/`;
const registryPrefix = `${normalizePath(registry)}/`;
const standalonePrefix = `${normalizePath(here)}/`;
const uiSdkPrefix = `${normalizePath(resolve(source, "ui-sdk"))}/`;
const virtualIcons = "virtual:vitehub-ui-icons";
const standInSet = "\0vitehub-ui-standalone-components";
const unusedStyles = /@import\s+["'](?:katex\/dist\/katex\.min\.css|comark-ui\/chat\/style\.css|@xterm\/xterm\/css\/xterm\.css)["']/;

const lucideIconSetSchema = v.object({
  aliases: v.optional(v.record(v.string(), v.object({ parent: v.string() }))),
  icons: v.record(v.string(), v.object({ body: v.string() })),
});

const standIns = ["ViteHubButton", "ViteHubDropdownMenu", "ViteHubIcon", "ViteHubModal", "ViteHubTooltip"];
const empty = ["ViteHubInput", "ViteHubTabs"];

const icons: Record<string, string> = Object.fromEntries([
  "arrow-left",
  "arrow-up",
  "arrow-up-right",
  "check",
  "chevron-left",
  "chevron-right",
  "circle-alert",
  "copy",
  "ellipsis",
  "external-link",
  "file",
  "inbox",
  "link",
  "list",
  "loader-circle",
  "pencil",
  "plus",
  "refresh-cw",
  "rotate-ccw",
  "send",
  "square",
  "trash-2",
  "x",
].map(name => [`i-lucide-${name}`, name]));

/**
 * Lets the styled parts run small, such as in an overlay that a page loads into a shadow root. It is the one place that
 * these builds get their stand-ins from:
 *
 * - the ui-sdk components that the parts render (`ui-sdk/components.ts`) become the stand-ins of `standalone/parts.ts`,
 *   and components that render nothing;
 * - the Markdown part becomes `standalone/markdown.ts`, which has no parser, highlighter, or KaTeX;
 * - the RelativeTime part becomes `standalone/relative-time.ts`, which uses a native `title` instead of loading
 *   `@ui-sdk/vue/tooltip` through a lazy chunk;
 * - the icon stand-in gets its icons as shapes;
 * - the stylesheet loses its Chat, KaTeX, and terminal imports, which the comment parts do not use.
 */
export function standaloneUI(): Plugin {
  return {
    name: "vitehub-ui-standalone",
    enforce: "pre",
    resolveId: {
      filter: {
        id: [
          /^virtual:vitehub-ui-icons$/,
          /(?:^|\/)ui-sdk\/components\.ts$/,
          /(?:^|\/)markdown\.ts$/,
          /(?:^|\/)RelativeTime\.vue$/,
        ],
      },
      handler(id, importer) {
        if (id === virtualIcons) return `\0${virtualIcons}`;
        if (!importer) return undefined;
        const from = normalizePath(importer);
        if (from.startsWith(standalonePrefix)) return undefined;
        if (from.startsWith(sourcePrefix)) {
          if (!from.startsWith(uiSdkPrefix) && /(^|\/)ui-sdk\/components\.ts$/.test(id)) return standInSet;
          if (/(^|\/)markdown\.ts$/.test(id)) return normalizePath(resolve(here, "markdown.ts"));
        }
        if ((from.startsWith(sourcePrefix) || from.startsWith(registryPrefix)) && /(^|\/)RelativeTime\.vue$/.test(id)) {
          return normalizePath(resolve(here, "relative-time.ts"));
        }
        return undefined;
      },
    },
    load: {
      filter: { id: [/^\0vitehub-ui-standalone-components$/, /^\0virtual:vitehub-ui-icons$/] },
      handler(id) {
        if (id === standInSet) {
          const none = empty.map(name => `export const ${name} = { name: "StandIn", render: () => null };`).join("\n");
          return `export { ${standIns.join(", ")} } from ${JSON.stringify(normalizePath(resolve(here, "parts.ts")))};\n${none}`;
        }
        if (id !== `\0${virtualIcons}`) return undefined;
        const require = createRequire(import.meta.url);
        const rawSet: unknown = JSON.parse(readFileSync(require.resolve("@iconify-json/lucide/icons.json"), "utf8"));
        const set = v.parse(lucideIconSetSchema, rawSet);
        const bodies = Object.fromEntries(Object.entries(icons).map(([className, name]) => {
          const icon = set.icons[name] ?? set.icons[set.aliases?.[name]?.parent ?? ""];
          invariant(icon, `the pinned Lucide set has the icon "${name}" of the fixed icon list`);
          return [className, iconShapes(name, icon.body)];
        }));
        for (const [className, d] of filledIcons) bodies[className] = [["path", { d, fill: "currentColor" }]];
        return `export const icons = ${JSON.stringify(bodies)};`;
      },
    },
    transform: {
      filter: { code: unusedStyles },
      handler(code, id) {
        if (/[\\/]ui[\\/]styles\.css(?:\?.*)?$/.test(id)) return code.replace(new RegExp(`^${unusedStyles.source}[^;\\n]*;?\\s*$`, "gm"), "");
        return undefined;
      },
    },
  };
}
