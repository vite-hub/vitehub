import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { invariant } from "@vite-hub/internal/invariant";
import type { Plugin } from "vite";

import { iconShapes } from "../internal/icon-shapes.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, "..");
const virtualIcons = "virtual:vitehub-ui-icons";
const standInSet = "\0vitehub-ui-standalone-components";
const uiSdk = resolve(source, "ui-sdk");
// The stylesheet imports of the Chat, KaTeX, and WorkspaceTerminal styles.
const unusedStyles = /@import\s+["'](?:katex\/dist\/katex\.min\.css|comark-chat\/style\.css|@xterm\/xterm\/css\/xterm\.css)["']/;

// The components that the comment parts render have stand-ins in `parts.ts`. The others render nothing.
const standIns = ["ViteHubButton", "ViteHubIcon", "ViteHubModal", "ViteHubTooltip"];
const empty = ["ViteHubDropdownMenu", "ViteHubInput", "ViteHubTabs"];

const icons: Record<string, string> = Object.fromEntries([
  "arrow-left",
  "arrow-up",
  "arrow-up-right",
  "check",
  "circle-alert",
  "copy",
  "external-link",
  "file",
  "inbox",
  "list",
  "loader-circle",
  "message-circle",
  "pencil",
  "plus",
  "refresh-cw",
  "rotate-ccw",
  "send",
  "square",
  "square-pen",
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
 * - the icon stand-in gets its icons as shapes;
 * - the stylesheet loses its Chat, KaTeX, and terminal imports, which the comment parts do not use.
 */
export function standaloneUI(): Plugin {
  return {
    name: "vitehub-ui-standalone",
    enforce: "pre",
    resolveId: {
      filter: { id: [/^virtual:vitehub-ui-icons$/, /(?:^|\/)ui-sdk\/components\.ts$/, /(?:^|\/)markdown\.ts$/] },
      handler(id, importer) {
        if (id === virtualIcons) return `\0${virtualIcons}`;
        if (importer?.startsWith(source) && !importer.startsWith(here) && !importer.startsWith(uiSdk) && /(^|\/)ui-sdk\/components\.ts$/.test(id)) return standInSet;
        if (importer?.startsWith(source) && !importer.startsWith(here) && /(^|\/)markdown\.ts$/.test(id)) return resolve(here, "markdown.ts");
        return undefined;
      },
    },
    load: {
      filter: { id: [/^\0vitehub-ui-standalone-components$/, /^\0virtual:vitehub-ui-icons$/] },
      handler(id) {
        if (id === standInSet) {
          const none = empty.map(name => `export const ${name} = { name: "StandIn", render: () => null };`).join("\n");
          return `export { ${standIns.join(", ")} } from ${JSON.stringify(resolve(here, "parts.ts"))};\n${none}`;
        }
        if (id !== `\0${virtualIcons}`) return undefined;
        const require = createRequire(import.meta.url);
        const set = JSON.parse(readFileSync(require.resolve("@iconify-json/lucide/icons.json"), "utf8")) as { aliases?: Record<string, { parent: string }>, icons: Record<string, { body: string }> };
        const bodies = Object.fromEntries(Object.entries(icons).map(([className, name]) => {
          // Lucide keeps renamed icons, such as `trash-2`, as aliases of the current name.
          const icon = set.icons[name] ?? set.icons[set.aliases?.[name]?.parent ?? ""];
          invariant(icon, `the pinned Lucide set has the icon "${name}" of the fixed icon list`);
          return [className, iconShapes(name, icon.body)];
        }));
        return `export const icons = ${JSON.stringify(bodies)};`;
      },
    },
    transform: {
      // The handler changes only the stylesheet's Chat, KaTeX, and terminal imports. An overlay imports it with `?inline`.
      filter: { code: unusedStyles },
      handler(code, id) {
        if (/[\\/]ui[\\/]styles\.css(?:\?.*)?$/.test(id)) return code.replace(new RegExp(`^${unusedStyles.source}[^;\\n]*;?\\s*$`, "gm"), "");
        return undefined;
      },
    },
  };
}
