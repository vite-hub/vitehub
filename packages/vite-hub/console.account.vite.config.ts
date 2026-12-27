import tailwindcss from "@tailwindcss/vite";
import ui from "@vite-hub/ui/vite";
import vue from "@vitejs/plugin-vue";
import { renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { bundledLanguagesInfo } from "shiki/langs";
import { defineConfig } from "vite";

import type { Plugin } from "vite";

import { registrySourceStyles } from "../ui/registry/source-styles";
import { consoleDocumentMetadata } from "./src/console/document-metadata";
import { consoleIcons } from "./src/console/icon-bundle";

const clientRoot = resolve(import.meta.dirname, "src/console/runtime/client");
const entry = resolve(import.meta.dirname, "src/console/hosted/account.html");

const uiEntry = resolve(import.meta.dirname, "../ui/src/index.ts");
const requireUI = createRequire(uiEntry);

const consoleShikiId = "\0vitehub-console-shiki";

function consoleShiki(): Plugin {
  const aliases = Object.fromEntries(bundledLanguagesInfo.flatMap(info => (info.aliases ?? []).map(alias => [alias, info.id])));
  const names = bundledLanguagesInfo.flatMap(info => [info.id, ...(info.aliases ?? [])]);
  const languages = resolve(clientRoot, "highlight-languages.ts");
  return {
    name: "vitehub-console-shiki",
    enforce: "pre",
    resolveId: { filter: { id: /^shiki(?:\/langs)?$/ }, handler: () => consoleShikiId },
    load: {
      filter: { id: /^\0vitehub-console-shiki$/ },
      handler: () => `import { createBundledHighlighter } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { consoleHighlightLanguages } from ${JSON.stringify(languages)};
export * from "shiki/core";
export { createJavaScriptRegexEngine } from "shiki/engine/javascript";
export { createOnigurumaEngine } from "shiki/engine/oniguruma";
const aliases = ${JSON.stringify(aliases)};
const plain = name => async () => ({ default: [{ name, scopeName: \`text.plain.\${name}\`, patterns: [] }] });
export const bundledLanguages = Object.fromEntries(${JSON.stringify(names)}.map((name) => {
  const id = aliases[name] ?? name;
  return [name, Object.hasOwn(consoleHighlightLanguages, id) ? consoleHighlightLanguages[id] : plain(name)];
}));
export const createHighlighter = createBundledHighlighter({ engine: createJavaScriptRegexEngine, langs: bundledLanguages, themes: {} });
`,
    },
  };
}

const pierreThemesId = "\0vitehub-console-pierre-themes:";

function consolePierreThemes(): Plugin {
  const variants = ["dark", "light"].flatMap(scheme => ["", "-soft", "-vibrant", "-protanopia-deuteranopia", "-tritanopia"].map(suffix => `pierre-${scheme}${suffix}`));
  return {
    name: "vitehub-console-pierre-themes",
    enforce: "pre",
    resolveId: {
      filter: { id: /^@pierre\/(?:theming\/themes|highlights\/themes\/loader)$/ },
      async handler(id, importer) {
        const resolved = await this.resolve(id, importer, { skipSelf: true });
        if (resolved) return pierreThemesId + resolved.id;
      },
    },
    load: {
      filter: { id: /^\0vitehub-console-pierre-themes:/ },
      handler(id) {
        const dir = dirname(id.slice(pierreThemesId.length));
        if (id.endsWith("loader.js")) return `export const themes = {${variants.map(name => `${JSON.stringify(name)}: () => import(${JSON.stringify(resolve(dir, `${name}.js`))})`).join(", ")}};`;
        return `export { pierreThemes, pierreThemes as themes } from ${JSON.stringify(resolve(dir, "collections/pierre.js"))};
export { createTheme } from ${JSON.stringify(resolve(dir, "modules/createTheme.js"))};`;
      },
    },
  };
}

const katexStyleImport = /^@import\s+["']katex\/dist\/katex\.min\.css["'];?\s*$/m;
const accountEntryPattern = /(?:account\.html|[\\/]console[\\/]runtime[\\/]client[\\/]main\.js)(?:\?|$)/;

const consoleConfig = (local: boolean, outDir: string) => defineConfig({
  base: local ? "/_vitehub/console/" : "/",
  experimental: local ? {
    renderBuiltUrl(_, { hostType }) {
      if (hostType !== "html") return { relative: true };
    },
  } : undefined,
  resolve: {
    alias: {
      "@vite-hub/kit/styles/tailwind.css": resolve(import.meta.dirname, "../kit/src/styles/tailwind.css"),
      "@vite-hub/ui/editor": resolve(import.meta.dirname, "../ui/src/editor.ts"),
      "@vite-hub/ui/primitive-rail": resolve(import.meta.dirname, "../ui/src/primitive-rail.ts"),
      "@vite-hub/ui/motion/core": resolve(import.meta.dirname, "../ui/src/motion-core.ts"),
      "@vite-hub/ui/motion": resolve(import.meta.dirname, "../ui/src/motion.ts"),
      "vite-hub/agent/vue": resolve(import.meta.dirname, "../agent/src/vue.ts"),
      "vite-hub/source/client": resolve(import.meta.dirname, "../source/src/client.ts"),
      "shiki/wasm": resolve(clientRoot, "shiki-wasm.ts"),
      "vue-router": resolve(import.meta.dirname, "node_modules/vue-router"),
    },
    dedupe: ["vue", "vue-router"],
  },
  publicDir: false,
  plugins: [
    {
      name: "vitehub-console-deferred-katex-styles",
      enforce: "pre",
      transform(code, id) {
        if (/[\\/]ui[\\/]dist[\\/]styles\.css$/.test(id)) return code.replace(katexStyleImport, "");
        if (/[\\/]katex[\\/]dist[\\/]katex\.min\.css$/.test(id)) {
          return code.replace(/,url\(fonts\/[\w-]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, "");
        }
      },
    },
    registrySourceStyles(),
    {
      name: "vitehub-console-ui",
      enforce: "pre",
      resolveId(id) {
        if (id === "@vite-hub/ui") return uiEntry;
        if (id.startsWith("comark-ui/") || id === "comark-ui") return requireUI.resolve(id);
      },
    },
    consoleShiki(),
    consolePierreThemes(),
    vue(),
    tailwindcss(),
    consoleIcons(),
    ...ui({ comark: false }),
    {
      name: "vitehub-console-document",
      transformIndexHtml(html) {
        const mode = `<meta name="vitehub-console-mode" content="${local ? "local" : "account"}">`;
        return html.replace("<!--vitehub-console-metadata-->", mode + consoleDocumentMetadata);
      },
      closeBundle() {
        renameSync(resolve(outDir, "src/console/hosted/account.html"), resolve(outDir, "index.html"));
        rmSync(resolve(outDir, "src"), { force: true, recursive: true });
      },
    },
  ],
  build: {
    assetsInlineLimit: filePath => /\.(?:woff2?|ttf|otf)$/.test(filePath) ? false : undefined,
    emptyOutDir: true,
    outDir,
    rolldownOptions: {
      input: { index: entry },
      output: {
        assetFileNames: "assets/[name]-[hash][extname]",
        chunkFileNames: "assets/chunks/[name]-[hash].js",
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            { name: "vue", priority: 30, tags: ["$initial"], test: /[\\/]node_modules[\\/](?:vue|@vue|vue-router|@vueuse)[\\/]/ },
            { name: "vendor", priority: 20, tags: ["$initial"], test: /[\\/]node_modules[\\/]/ },
            { name: "boot", priority: 10, tags: ["$initial"], test: id => !accountEntryPattern.test(id) },
            { name: "motion", priority: 5, test: /[\\/]ui[\\/]src[\\/]motion(?:[\\/]|[.-])/ },
          ],
        },
        entryFileNames: "assets/console-[hash].js",
      },
    },
  },
});

export default defineConfig(({ mode }) => {
  const local = mode === "console-local";
  return consoleConfig(local, resolve(import.meta.dirname, local ? "dist/console-local" : ".vitehub/console-account"));
});
