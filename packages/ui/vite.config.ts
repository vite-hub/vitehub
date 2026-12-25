import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { registrySourceStyles } from "./registry/source-styles.ts";
import { defineConfig } from "vite-plus";
import { normalizePackageExports, packDefaults } from "@vite-hub/internal/package-exports";

interface LightningCssModule {
  transform(options: { filename: string; code: Uint8Array; minify: boolean }): { code: Uint8Array };
}

// SAFETY: Vite depends on `lightningcss`, whose runtime export provides `transform({ filename, code, minify })`.
const lightningcss = createRequire(createRequire(import.meta.url).resolve("vite"))("lightningcss") as LightningCssModule;

const scopedStyles = ["chat", "comments", "core", "primitive-rail", "review", "workspace"] as const;
const preservedRootImports = new Set(["./theme-focus-ring.css", "./comment-marks.css"]);

const parts = Object.fromEntries(["components", "composables", "headless", "playground", "workspace", "workspace/runners"].flatMap((dir) =>
  readdirSync(new URL(`src/${dir}/`, import.meta.url))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => [`parts/${dir}/${file.slice(0, -3)}`, `src/${dir}/${file}`]),
));

const vegaCanvasBrowser = fileURLToPath(new URL("vega-canvas.browser.js", import.meta.resolve("vega-canvas")));

const shikiWithoutUnwasm: Record<string, string> = {
  "shiki/core": "@shikijs/core",
  "shiki/wasm": "@shikijs/engine-oniguruma/wasm-inlined",
};

function inlineStyles(fileUrl: URL, preserve: ReadonlySet<string> = new Set()): string {
  const css = readFileSync(fileUrl, "utf8");
  return css.replace(
    /^@import "((?:\.\.?\/[^"]+|comark-ui\/chat\/style)\.css)"(?:\s+layer\(([\w-]+)\))?;\n?/gm,
    (match, spec: string, layer: string | undefined) => {
      if (preserve.has(spec)) return match;
      const inlined = inlineStyles(spec.startsWith(".") ? new URL(spec, fileUrl) : new URL(import.meta.resolve(spec)));
      return layer ? `@layer ${layer} {\n${inlined}\n}\n` : `${inlined}\n`;
    },
  );
}

function minifyCss(css: string, filename: string): string {
  return Buffer.from(lightningcss.transform({ filename, code: Buffer.from(css), minify: true }).code).toString("utf8");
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
        name: "vitehub-ui-shiki-without-unwasm",
        resolveId: {
          order: "pre",
          handler: (id: string) => (Object.hasOwn(shikiWithoutUnwasm, id) ? { id: shikiWithoutUnwasm[id]!, external: true } : undefined),
        },
      },
      {
        name: "vitehub-ui-styles",
        generateBundle() {
          const full = inlineStyles(new URL("styles.css", import.meta.url), preservedRootImports);
          this.emitFile({ type: "asset", fileName: "styles.css", source: minifyCss(full, "styles.css") });
          for (const name of scopedStyles) {
            const fileName = `styles/${name}.css`;
            const scoped = inlineStyles(new URL(fileName, import.meta.url));
            this.emitFile({ type: "asset", fileName, source: minifyCss(scoped, fileName) });
          }
        },
      },
    ],
    copy: [{ from: "theme-focus-ring.css", to: "dist" }, { from: "comment-marks.css", to: "dist" }],
    deps: {
      alwaysBundle: [/@pierre\//, "@vite-hub/icons", "@vite-hub/runtime", "@vite-hub/blob/client", /^comark-/, "vega-canvas"],
      neverBundle: [
        "vega-loader",
        "#app",
        "@comark/vue",
        /^@comark\/vue\//,
        "@nuxt/kit",
        "ai",
        "nuxt",
        "vue",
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
      "diffs/core": "src/diffs-core.ts",
      "file-tree": "src/file-tree.ts",
      "file-tree/core": "src/file-tree-core.ts",
      highlight: "src/highlight.ts",
      "highlight/core": "src/highlight-core.ts",
      markdown: "src/markdown.ts",
      "markdown/core": "src/markdown-core.ts",
      "markdown/string-core": "src/markdown-string-core.ts",
      editor: "src/editor.ts",
      playground: "src/playground.ts",
      "primitive-rail": "src/primitive-rail.ts",
      "editor-preview": "src/editor-preview.ts",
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
        return {
          ...normalized,
          "./comment-marks.css": "./dist/comment-marks.css",
          "./styles.css": "./dist/styles.css",
          ...Object.fromEntries(scopedStyles.map((name) => [`./styles/${name}.css`, `./dist/styles/${name}.css`])),
        };
      },
      inlinedDependencies: false,
    },
  },
});
