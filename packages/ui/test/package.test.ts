import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js";

interface PackageManifest {
  dependencies: Record<string, string>;
  exports: Record<string, unknown>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
}

function parsePackageManifest(source: string): PackageManifest {
  const value: unknown = JSON.parse(source);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid @vite-hub/ui package manifest.");
  }
  const dependencies = stringRecord("dependencies" in value ? value.dependencies : undefined);
  const exports = unknownRecord("exports" in value ? value.exports : undefined);
  const peerDependencies = stringRecord(
    "peerDependencies" in value ? value.peerDependencies : undefined,
  );
  const peerDependenciesMeta = optionalPeerRecord(
    "peerDependenciesMeta" in value ? value.peerDependenciesMeta : undefined,
  );
  if (!dependencies || !exports || !peerDependencies || !peerDependenciesMeta) {
    throw new TypeError("Invalid @vite-hub/ui package manifest maps.");
  }
  return { dependencies, exports, peerDependencies, peerDependenciesMeta };
}

function unknownRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  return { ...value };
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  const record = unknownRecord(value);
  if (!record || Object.values(record).some((entry) => typeof entry !== "string")) return;
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, String(entry)]));
}

function optionalPeerRecord(value: unknown): Record<string, { optional?: boolean }> | undefined {
  const record = unknownRecord(value);
  if (!record) return;
  const entries: Array<[string, { optional?: boolean }]> = [];
  for (const [key, entry] of Object.entries(record)) {
    const metadata = unknownRecord(entry);
    if (!metadata || (metadata.optional !== undefined && typeof metadata.optional !== "boolean")) {
      return;
    }
    entries.push([key, metadata.optional === undefined ? {} : { optional: metadata.optional }]);
  }
  return Object.fromEntries(entries);
}

const packageJson = parsePackageManifest(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const stylesheet = readFileSync(new URL("../dist/styles.css", import.meta.url), "utf8");
const sourceStylesheet = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

const publicEntries = [".", "./comments/core", "./diffs", "./diffs/core", "./editor", "./editor/core", "./editor-preview", "./file-tree", "./file-tree/core", "./headless", "./highlight", "./highlight/core", "./markdown", "./markdown/core", "./markdown/string-core", "./markdown-editor", "./message-parts", "./motion", "./motion/core", "./nuxt", "./playground", "./primitive-rail", "./vite", "./workspace"];
const scopedStyleEntries = ["./styles/chat.css", "./styles/comments.css", "./styles/core.css", "./styles/primitive-rail.css", "./styles/review.css", "./styles/workspace.css"];

describe("@vite-hub/ui package contract", () => {
  it("exposes the documented entrypoints", () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([...publicEntries, ...scopedStyleEntries, "./comment-marks.css", "./package.json", "./styles.css"].sort());
    expect(packageJson.peerDependencies).toMatchObject({
      "@iconify-json/lucide": expect.any(String),
      ai: expect.any(String),
      vite: expect.any(String),
      vue: expect.any(String),
    });
    expect(packageJson.peerDependenciesMeta).toEqual({
      "@floating-ui/dom": { optional: true },
      "@iconify-json/lucide": { optional: true },
      "@tiptap/core": { optional: true },
      "@tiptap/extension-drag-handle": { optional: true },
      "@tiptap/extension-drag-handle-vue-3": { optional: true },
      "@tiptap/extension-image": { optional: true },
      "@tiptap/extension-list": { optional: true },
      "@tiptap/extension-table": { optional: true },
      "@tiptap/pm": { optional: true },
      "@tiptap/starter-kit": { optional: true },
      "@tiptap/vue-3": { optional: true },
      vite: { optional: true },
    });
  });

  it.each(publicEntries)("loads JavaScript entrypoint %s from the built package", async (entry) => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/ui", [entry]);
  });

  it("ships flat console surfaces that fill their containers", () => {
    expect(stylesheet).not.toContain("/*");
    for (const slot of ["chat", "chat-session", "agent-session", "workbench"]) {
      expect(stylesheet, slot).toMatch(new RegExp(`\\[data-slot=["']?${slot}["']?\\]\\{[^}]*height:\\s*100%[^}]*min-height:\\s*0|min-height:\\s*0[^}]*height:\\s*100%`));
    }
    const surfaces = stylesheet.replace(/\[data-slot=["']?agent-session-bubble["']?\]\[data-folded\]\s*\[data-slot=["']?agent-session-bubble-text["']?\]\s*\{[^}]*\}/g, "")
      .replace(/\[data-slot=["']?workbench-(?:panel|column)-header["']?\]:{1,2}after[^{}]*\{[^}]*\}/g, "");
    expect(surfaces).not.toMatch(/mask-image|linear-gradient/);
    const blurred = [...surfaces.matchAll(/([^{}]+)\{[^{}]*backdrop-filter:/g)].map(match => match[1]);
    expect(blurred).toEqual([
      ":is([data-slot=dropdown-menu-content],[data-slot=dropdown-menu-sub-content])",
      "[data-slot=page-pill]",
      "[data-slot=page-pill-tab]",
    ]);
  });

  it("ships minified scoped surface stylesheets smaller than the full bundle", () => {
    const commentsCss = readFileSync(new URL("../dist/styles/comments.css", import.meta.url), "utf8");
    const coreCss = readFileSync(new URL("../dist/styles/core.css", import.meta.url), "utf8");
    const railCss = readFileSync(new URL("../dist/styles/primitive-rail.css", import.meta.url), "utf8");
    const chatCss = readFileSync(new URL("../dist/styles/chat.css", import.meta.url), "utf8");
    const workspaceCss = readFileSync(new URL("../dist/styles/workspace.css", import.meta.url), "utf8");

    for (const [name, css] of [["comments", commentsCss], ["core", coreCss], ["rail", railCss], ["chat", chatCss], ["workspace", workspaceCss]] as const) {
      expect(css, name).not.toContain("/*");
      expect(css.length, name).toBeLessThan(stylesheet.length);
      expect(css, name).toContain("--vh-border-accented:");
    }

    expect(commentsCss).toContain("comment-layer");
    expect(commentsCss).toContain("comment-image-stack-remove");
    expect(commentsCss).toContain("vh-image-dialog");
    expect(commentsCss).not.toContain("@import");
    expect(commentsCss).not.toContain("agent-session");
    expect(commentsCss).not.toContain("vh-ws-shell");

    expect(railCss).toContain("--vh-bg-muted:");
    expect(railCss).toContain("--vh-bg-accented:");
    expect(railCss).toContain("vh-primitive-rail");
    expect(railCss).not.toContain("@import");

    expect(coreCss).toContain("vh-primitive-rail");
    expect(coreCss).not.toContain(".cht-trace");
    expect(coreCss).not.toContain("@xterm/xterm/css/xterm.css");
    expect(coreCss).not.toContain("comment-layer");

    expect(chatCss).toContain("agent-session");
    for (const css of [stylesheet, chatCss]) {
      expect(css).toContain(".cht-trace");
      expect(css).not.toMatch(/@import[^;]*comark-/);
    }
    expect(chatCss).not.toContain("@xterm/xterm/css/xterm.css");
    expect(chatCss).not.toContain("comment-layer");

    expect(workspaceCss).toContain("vh-ws-shell");
    expect(workspaceCss).toContain("@xterm/xterm/css/xterm.css");
    expect(workspaceCss).not.toContain(".cht-trace");
    expect(workspaceCss).not.toContain("comment-layer");
  });

  it("adds collaborative editing and device previews to Comments without the rest of Core", () => {
    const review = readFileSync(new URL("../dist/styles/review.css", import.meta.url), "utf8");
    const comments = readFileSync(new URL("../dist/styles/comments.css", import.meta.url), "utf8");
    for (const selector of ["comment-panel", "connection-status", "device-frame", "vh-editor-toolbar", "collaboration-carets__caret"]) {
      expect(review).toContain(selector);
    }
    expect(review).not.toMatch(/@import|vh-primitive-rail|filter-search|sync-status/);
    expect(review.length - comments.length).toBeLessThan(12_000);
  });

  it("styles fenced Markdown replies in the scoped Comments stylesheet", () => {
    const commentsCss = readFileSync(new URL("../dist/styles/comments.css", import.meta.url), "utf8");
    expect(commentsCss).toMatch(/\[data-slot=["']?code-block-line["']?\]\{[^}]*display:block/);
    expect(commentsCss).toMatch(/\[data-slot=["']?code-block-content["']?\]\{[^}]*overflow:auto/);
    expect(commentsCss).toMatch(/\[data-slot=["']?copy-button["']?\]\{[^}]*display:inline-flex/);
  });

  it.each(["agent-session", "empty"])("keeps %s as a private component module", (name) => {
    expect(existsSync(new URL(`../dist/parts/components/${name}.js`, import.meta.url))).toBe(true);
    expect(readFileSync(new URL("../dist/index.js", import.meta.url), "utf8")).toMatch(new RegExp(`from "\\./(parts/components/${name}|${name}-[\\w-]+)\\.js"`, "i"));
  });

  it("keeps WebContainer, CodeMirror, and xterm out of the root barrel, and loads the editor and terminal on demand", () => {
    const dist = new URL("../dist/", import.meta.url);
    const read = (name: string) => readFileSync(new URL(name, dist), "utf8");
    const root = read("index.js");
    for (const name of ["@vite-hub/web-container", "@codemirror/", "@xterm/"]) expect(root, name).not.toContain(name);
    const webContainerImporters = (readdirSync(dist, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".js") && /from\s*"@vite-hub\/web-container(?:\/vue)?"/.test(read(name)));
    const runnerChunk = read("parts/workspace/runners/web-container.js").match(/from "\.\.\/\.\.\/\.\.\/(web-container-[\w-]+\.js)"/)?.[1];
    expect(runnerChunk).toBeDefined();
    expect(webContainerImporters).toEqual([runnerChunk]);
    expect(read("parts/workspace/workspace-editor.js")).not.toMatch(/from\s*"@codemirror\//);
    expect(read("parts/workspace/workspace-terminal.js")).not.toMatch(/from\s*"@xterm\//);
    expect(read("parts/workspace/workspace-terminal.js")).toMatch(/import\("@xterm\/xterm"\)/);
    for (const part of [runnerChunk!, "parts/workspace/runners/web-container.js", "parts/workspace/runners/render.js", "parts/workspace/workspace.js"]) {
      expect(read(part), part).not.toMatch(/from\s*"@(?:codemirror|xterm)\//);
    }
  });

  it("keeps Tiptap out of the root barrel and its own dependency", () => {
    const dist = new URL("../dist/", import.meta.url);
    expect(readFileSync(new URL("index.js", dist), "utf8")).not.toContain("@tiptap/");
    const seen = new Set<string>();
    const queue = ["markdown-editor.js"];
    for (const file of queue) {
      if (seen.has(file)) continue;
      seen.add(file);
      queue.push(...[...readFileSync(new URL(file, dist), "utf8").matchAll(/from "\.\/([\w-]+\.js)"/g)].map((match) => match[1]!));
    }
    const shared = [...seen].filter((file) => /^editor-[\w-]+\.js$/.test(file));
    expect(shared).toHaveLength(1);
    expect(readFileSync(new URL(shared[0]!, dist), "utf8")).toMatch(/from\s*"@tiptap\/vue-3"/);
  });

  it("ships message parts without a separate chat package", () => {
    expect(packageJson.dependencies).not.toHaveProperty("comark-chat");
    const dist = new URL("../dist/", import.meta.url);
    for (const file of readdirSync(dist).filter(name => /^message-parts.*\.(js|d\.ts)$/.test(name))) {
      expect(readFileSync(new URL(file, dist), "utf8"), file).not.toMatch(/from ["']comark-(chat|ui)\b/);
    }
  });

  it("builds a Chat consumer without Nuxt UI or editor peers", async () => {
    const entry = "\0chat-consumer";
    await build({
      configFile: false,
      logLevel: "silent",
      build: { write: false, minify: false, rolldownOptions: { input: entry } },
      plugins: [{
        name: "chat-consumer",
        enforce: "pre",
        resolveId(id) {
          if (id === entry) return id;
          if (id === "@vite-hub/ui") return fileURLToPath(new URL("../dist/index.js", import.meta.url));
          if (/^@(?:nuxt\/ui(?:\/|$)|tiptap\/)/.test(id)) this.error(`Chat must not resolve ${id}`);
          return undefined;
        },
        load(id) {
          if (id === entry) return 'import { Chat } from "@vite-hub/ui"; document.title = Chat.name;';
          return undefined;
        },
      }],
    });
  }, 30_000);

  it("keeps KaTeX out of the global stylesheet", () => {
    expect(sourceStylesheet).not.toContain("katex");
    expect(stylesheet).not.toContain("KaTeX_Main");
  });

  it("imports Shiki's core and WebAssembly from declared dependencies that load without a WebAssembly bundler plugin", () => {
    const dist = new URL("../dist/", import.meta.url);
    const imported = new Set(
      readdirSync(dist)
        .filter((name) => name.endsWith(".js"))
        .flatMap((name) => [...readFileSync(new URL(name, dist), "utf8").matchAll(/(?:from\s*|import\()"([^".][^"]*)"/g)].map((match) => match[1]!)),
    );

    expect([...imported].filter((name) => name === "shiki/core" || name.includes("wasm"))).toEqual(["@shikijs/engine-oniguruma/wasm-inlined"]);
    expect(imported).toContain("@shikijs/core");
    expect(packageJson.dependencies).toHaveProperty("@shikijs/core");
    expect(packageJson.dependencies).toHaveProperty("@shikijs/engine-oniguruma");
  });

  it("keeps the Pierre renderer behind an on-demand chunk", () => {
    const dist = new URL("../dist/", import.meta.url);
    const sources = ["index.js", ...readdirSync(dist).filter((name) => /^(?:code-view|PatchDiff)-[^/]+\.js$/.test(name))]
      .map((name) => readFileSync(new URL(name, dist), "utf8"));
    const rendererImport = sources
      .map((source) => source.match(/import\("\.\/(diffs\.js)"\)/)?.[1])
      .find((name): name is string => name !== undefined);

    expect(rendererImport).toBeDefined();
    expect(existsSync(new URL(rendererImport!, dist))).toBe(true);
  });

  it("keeps motion and @ui-sdk out of the Nuxt runtime plugin boot graph", () => {
    const dist = new URL("../dist/", import.meta.url);
    const seen = new Set<string>();
    const queue = ["runtime/nuxt-plugin.js"];
    for (const file of queue) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(new URL(file, dist), "utf8");
      const base = new URL(file, dist);
      for (const match of source.matchAll(/from\s*"(\.[^"]+)"/g)) {
        const next = new URL(match[1]!, base).pathname.slice(dist.pathname.length);
        queue.push(next);
      }
      expect(source, file).not.toMatch(/from\s*"@ui-sdk\//);
    }
    for (const file of seen) {
      expect(file, "nuxt-plugin static graph").not.toMatch(/motion/);
    }
    const deferredChunk = [...seen].find((file) => /import\("\.\/motion\.js"\)/.test(readFileSync(new URL(file, dist), "utf8")));
    expect(deferredChunk).toBeDefined();
  });

  it("keeps @ui-sdk/vue/tooltip out of the RelativeTime static import graph", () => {
    const dist = new URL("../dist/", import.meta.url);
    const seen = new Set<string>();
    const queue = ["parts/components/relative-time.js"];
    for (const file of queue) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(new URL(file, dist), "utf8");
      const base = new URL(file, dist);
      for (const match of source.matchAll(/from\s*"(\.[^"]+)"/g)) {
        const specifier = match[1];
        if (!specifier) continue;
        const next = new URL(specifier, base).pathname.slice(dist.pathname.length);
        queue.push(next);
      }
      expect(source, file).not.toMatch(/from\s*"@ui-sdk\//);
    }
    const lazyMatch = [...seen]
      .map((file) => readFileSync(new URL(file, dist), "utf8").match(/import\("\.\/(RelativeTimeTooltip-[\w-]+\.js)"\)/)?.[1])
      .find((name): name is string => name !== undefined);
    expect(lazyMatch).toBeDefined();
    if (!lazyMatch) return;
    expect(existsSync(new URL(lazyMatch, dist))).toBe(true);
    expect(readFileSync(new URL(lazyMatch, dist), "utf8")).toMatch(/from\s*"@ui-sdk\/vue\/tooltip"/);
  });

  it("keeps the number helper out of the RollNumber static import graph", async () => {
    const dist = new URL("../dist/", import.meta.url);
    const motionPart = readFileSync(new URL("parts/components/motion.js", dist), "utf8");
    const rollChunk = motionPart.match(/from\s*"\.\.\/\.\.\/(RollNumber-[\w-]+\.js)"/)?.[1];
    expect(rollChunk).toBeDefined();
    if (!rollChunk) return;

    const seen = new Set<string>();
    const queue = [rollChunk];
    for (const file of queue) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(new URL(file, dist), "utf8");
      const base = new URL(file, dist);
      for (const match of source.matchAll(/from\s*"(\.[^"]+)"/g)) {
        const specifier = match[1];
        if (!specifier) continue;
        const next = new URL(specifier, base).pathname.slice(dist.pathname.length);
        queue.push(next);
      }
      expect(source, file).not.toMatch(/from\s*"@vite-hub\/ui\/motion/);
    }
    for (const file of seen) {
      expect(file, "RollNumber static graph").not.toMatch(/^(?:motion|number|frame|tween)[.-]/);
    }
    expect(readFileSync(new URL(rollChunk, dist), "utf8")).toMatch(/import\("\.\/number-[\w-]+\.js"\)/);

    const entry = "\0roll-number-consumer";
    const result = await build({
      configFile: false,
      logLevel: "silent",
      build: { write: false, minify: false, rolldownOptions: { external: ["vue"], input: entry } },
      plugins: [{
        name: "roll-number-consumer",
        enforce: "pre",
        resolveId(id) {
          if (id === entry) return id;
          if (id === "@vite-hub/ui/parts/motion") return fileURLToPath(new URL("../dist/parts/components/motion.js", import.meta.url));
          return undefined;
        },
        load(id) {
          if (id === entry) return 'import { RollNumber } from "@vite-hub/ui/parts/motion"; globalThis.__ROLL__ = RollNumber;';
          return undefined;
        },
      }],
    });
    const chunks = (Array.isArray(result) ? result.flatMap((r) => r.output) : "output" in result ? result.output : [])
      .filter((item) => item.type === "chunk");
    const entryChunk = chunks.find((chunk) => chunk.isEntry);
    expect(entryChunk).toBeDefined();
    expect(entryChunk?.code).not.toContain("data-motion-glyph");
    expect(entryChunk?.dynamicImports.length).toBeGreaterThan(0);
  }, 30_000);
});
