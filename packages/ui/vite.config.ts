import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { registrySourceStyles } from "./registry/source-styles.ts";
import { defineConfig } from "vite-plus";
import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

const parts = Object.fromEntries(["components", "composables", "headless", "playground", "workspace", "workspace/runners"].flatMap((dir) =>
  readdirSync(new URL(`src/${dir}/`, import.meta.url))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => [`parts/${dir}/${file.slice(0, -3)}`, `src/${dir}/${file}`]),
));

const vegaCanvasBrowser = fileURLToPath(new URL("vega-canvas.browser.js", import.meta.resolve("vega-canvas")));

function inlineRegistryStyles(css: string): string {
  return css.replace(/^@import "\.\/(registry\/[\w-]+\/[\w-]+\.css)";\n/gm, (_, path: string) => readFileSync(new URL(path, import.meta.url), "utf8"));
}

export default defineConfig({
  pack: {
    ...packDefaults,
    alias: { "vega-canvas": vegaCanvasBrowser },
    dts: { vue: true },
    plugins: [
      registrySourceStyles(),
      vue({ isProduction: true }),
      {
        name: "vitehub-ui-styles",
        generateBundle() {
          this.emitFile({ type: "asset", fileName: "styles.css", source: inlineRegistryStyles(readFileSync(new URL("styles.css", import.meta.url), "utf8")) });
        },
      },
    ],
    copy: [{ from: "theme.css", to: "dist" }, { from: "theme-focus-ring.css", to: "dist" }, { from: "comment-marks.css", to: "dist" }],
    deps: {
      alwaysBundle: [/@pierre\//, "@vite-hub/icons", "@vite-hub/runtime", "@vite-hub/blob/client", /^comark-(?!chat(?:\/|$))/, "vega-canvas"],
      neverBundle: [
        "vega-loader",
        "#app",
        "@comark/vue",
        /^@comark\/vue\//,
        "@nuxt/kit",
        "@nuxt/ui",
        /^@nuxt\/ui\//,
        "ai",
        "nuxt",
        "vue",
        "reka-ui",
        "vite",
        "@vite-hub/web-container",
        /^@vite-hub\/web-container\//,
        /^@codemirror\//,
        "@lezer/highlight",
        /^@xterm\//,
        /^@tiptap\//,
      ],
      onlyBundle: false,
    },
    entry: {
      ...parts,
      index: "src/index.ts",
      headless: "src/headless.ts",
      diffs: "src/diffs.ts",
      "file-tree": "src/file-tree.ts",
      highlight: "src/highlight.ts",
      markdown: "src/markdown.ts",
      editor: "src/editor.ts",
      theme: "src/theme.ts",
      playground: "src/playground.ts",
      "markdown-editor": "src/markdown-editor.ts",
      "message-parts": "src/message-parts.ts",
      motion: "src/motion.ts",
      "motion/core": "src/motion-core.ts",
      workspace: "src/workspace.ts",
      nuxt: "src/nuxt.ts",
      "runtime/nuxt-plugin": "src/runtime/nuxt-plugin.ts",
      vite: "src/vite.ts",
    },
    exports: {
      customExports(exports) {
        const publicExports = Object.fromEntries(
          Object.entries(exports)
            .filter(([key]) => key !== "./runtime/nuxt-plugin" && !key.startsWith("./parts/"))
            .map(([key, value]) => {
              if (typeof value !== "string" || !value.endsWith(".js")) return [key, value];
              return [key, { types: value.replace(/\.js$/, ".d.ts"), import: value }];
            }),
        );
        const normalized = normalizePackageExports(publicExports);
        for (const key of Object.keys(normalized)) {
          if (key !== "." && key !== "./headless" && key !== "./nuxt" && key !== "./vite") {
            const entry = normalized[key];
            if (entry && typeof entry === "object") delete entry.require;
          }
        }
        return { ...normalized, "./comment-marks.css": "./dist/comment-marks.css", "./styles.css": "./dist/styles.css", "./theme.css": "./dist/theme.css" };
      },
      inlinedDependencies: false,
    },
  },
});
