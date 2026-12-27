import type { Plugin } from "vite";

const katexCssId = /[\\/]katex[\\/]dist[\\/]katex\.min\.css(?:\?.*)?$/;
const rawOrUrlQuery = /[?&](?:raw|url)(?:&|$)/;
const legacyKatexFonts = /,\s*url\((?:"|')?fonts\/[\w-]+\.(?:woff|ttf)(?:"|')?\)\s*format\(["'](?:woff|truetype)["']\)/g;

export const katexWoff2PluginName = "vite-hub:ui:katex-woff2";

/**
 * Drops `.woff` and `.ttf` `@font-face` fallbacks from `katex/dist/katex.min.css`, keeping `.woff2` so builds emit
 * 20 font assets instead of 60.
 */
export function stripLegacyKatexFonts(css: string): string {
  return css.replace(legacyKatexFonts, "");
}

export function katexWoff2Plugin(): Plugin {
  return {
    name: katexWoff2PluginName,
    enforce: "pre",
    transform: {
      filter: { id: katexCssId },
      handler(code, id) {
        if (!katexCssId.test(id) || rawOrUrlQuery.test(id)) return;
        const stripped = stripLegacyKatexFonts(code);
        return stripped === code ? undefined : stripped;
      },
    },
  };
}
