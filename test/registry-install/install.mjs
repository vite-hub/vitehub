import { execFile, execFileSync } from "node:child_process";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const published = join(root, "docs/public/r");
const { chromium } = createRequire(join(root, "packages/ui/package.json"))("playwright-core");

const shadcn = "shadcn-vue@2.9.0";
const versions = {
  vue: "3.5.46",
  vite: "^8.0.0",
  pluginVue: "^6.0.0",
  tailwind: "^4.1.0",
  typescript: "^6.0.0",
  nuxt: "npm:nuxt-nightly@5.0.0-2611222336-0ed8910",
  nuxtUI: "4.13.0",
  vueVirtual: "3.13.52",
};

execFileSync(process.execPath, [join(root, "packages/ui/registry/build.ts")], { stdio: "inherit" });
const index = JSON.parse(readFileSync(join(published, "registry.json"), "utf8"));
const publishedOnly = process.env.REGISTRY_PUBLISHED === "1";
const stableOnly = process.env.REGISTRY_PUBLISHED === "stable";
const npmOnly = publishedOnly || stableOnly;
const engineExamples = ["example-code-block", "example-code-view", "example-file-tree", "example-markdown", "example-markdown-editor", "example-chat", "example-chat-message", "example-message-parts", "example-chat-session", "chat-app", "example-agent-session"];
const engineItems = new Set([...engineExamples, "code-view", "file-tree", "markdown", "markdown-editor", "chat", "chat-message", "message-parts", "chat-session", "agent-session"]);
const items = publishedOnly ? engineExamples : index.items.map((item) => item.name).filter((name) => !stableOnly || !engineItems.has(name));
const examples = items.filter((name) => name.startsWith("example-") || name === "chat-app");

function exampleImports() {
  return examples.map((name, position) => {
    const file = readdirSync(join(root, "packages/ui/registry", name)).find((entry) => entry.endsWith(".vue"));
    return { name: `Example${position}`, path: `@/components/vitehub/${name}/${file}` };
  });
}

function page({ script = "", template = "" } = {}) {
  const imports = exampleImports();
  return `<script setup lang="ts">
${[...imports.map(({ name, path }) => `import ${name} from "${path}";`), script].join("\n")}
</script>

<template>
  <main data-test="examples" style="display: grid; gap: 24px; padding: 24px">
${[...imports.map(({ name }) => `    <${name} />`), template].join("\n")}
  </main>
</template>
`;
}

function lazyPage({ script = "", template = "" } = {}) {
  return `<script setup lang="ts">
import { defineAsyncComponent } from "vue";
${script}
const Examples = defineAsyncComponent(() => import("./examples.vue"));
</script>

<template>
  <Examples />
${template}
</template>
`;
}

const viteFiles = (extraDependencies = {}) => ({
  "package.json": JSON.stringify({
    name: "registry-install-vite",
    private: true,
    type: "module",
    scripts: { build: "vite build" },
    dependencies: { vue: versions.vue, ...extraDependencies },
    devDependencies: {
      "@tailwindcss/vite": versions.tailwind,
      "@vitejs/plugin-vue": versions.pluginVue,
      tailwindcss: versions.tailwind,
      typescript: versions.typescript,
      vite: versions.vite,
    },
  }, null, 2),
  "index.html": `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>registry install</title></head>
  <body><div id="app"></div><script type="module" src="/src/main.ts"></script></body>
</html>
`,
  "vite.config.ts": `import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
});
`,
  "tsconfig.json": JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] }, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", strict: true },
    include: ["src"],
  }, null, 2),
  "src/style.css": `@import "tailwindcss";\n`,
  "src/main.ts": `import { createApp } from "vue";
import "./style.css";
import App from "./App.vue";

createApp(App).mount("#app");
`,
});

const nuxtFiles = (modules = []) => ({
  "package.json": JSON.stringify({
    name: "registry-install-nuxt",
    private: true,
    type: "module",
    scripts: { build: "nuxt build" },
    dependencies: {
      nuxt: versions.nuxt,
      vue: versions.vue,
      ...(modules.includes("@nuxt/ui") ? { "@nuxt/ui": versions.nuxtUI } : { "@tailwindcss/vite": versions.tailwind }),
      tailwindcss: versions.tailwind,
    },
    devDependencies: { typescript: versions.typescript },
    ...(modules.includes("@nuxt/ui") ? {
      overrides: { "@nuxt/ui": { "@tanstack/vue-virtual": versions.vueVirtual } },
    } : {}),
  }, null, 2),
  "nuxt.config.ts": modules.includes("@nuxt/ui")
    ? `export default defineNuxtConfig({
  modules: ["@nuxt/ui"],
  css: ["~/assets/css/main.css"],
  compatibilityDate: "2026-11-01",
});
`
    : `import tailwindcss from "@tailwindcss/vite";

export default defineNuxtConfig({
  css: ["~/assets/css/main.css"],
  vite: { plugins: [tailwindcss()] },
  compatibilityDate: "2026-11-01",
});
`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./app/*"], "~/*": ["./app/*"] } } }, null, 2),
  "app/assets/css/main.css": modules.includes("@nuxt/ui") ? `@import "tailwindcss";\n@import "@nuxt/ui";\n` : `@import "tailwindcss";\n`,
});

function componentsJson(css, registry) {
  return JSON.stringify({
    $schema: "https://shadcn-vue.com/schema.json",
    style: "new-york",
    typescript: true,
    tailwind: { config: "", css, baseColor: "neutral", cssVariables: true, prefix: "" },
    aliases: { components: "@/components", composables: "@/composables", utils: "@/lib/utils", ui: "@/components/ui", lib: "@/lib" },
    iconLibrary: "lucide",
    registries: { "@vitehub": registry },
  }, null, 2);
}

const apps = {
  "vite-vue": {
    files: () => ({ ...viteFiles(), "src/App.vue": page() }),
    init: (registry) => [["init", "--preset", registry.replace("{name}", "base"), "--yes", "--force", "--silent"]],
    serve: "static",
    css: "src/style.css",
    reka: false,
  },
  nuxt: {
    files: (registry) => ({ ...nuxtFiles(), "components.json": componentsJson("app/assets/css/main.css", registry), "app/app.vue": lazyPage(), "app/examples.vue": page() }),
    init: () => [],
    serve: "nitro",
    css: "app/assets/css/main.css",
    reka: false,
  },
  "shadcn-reka": {
    files: () => ({
      ...viteFiles(),
      "src/App.vue": page({ script: 'import { Button } from "@/components/ui/button";', template: '    <Button data-test="stock">Stock shadcn-vue</Button>' }),
    }),
    init: () => [["init", "--defaults", "--template", "vite", "--base", "reka", "--yes", "--force", "--silent"], ["add", "button", "--yes", "--silent"]],
    serve: "static",
    css: "src/style.css",
    reka: true,
  },
  "nuxt-ui": {
    files: (registry) => ({
      ...nuxtFiles(["@nuxt/ui"]),
      "components.json": componentsJson("app/assets/css/main.css", registry),
      "app/app.vue": lazyPage({ template: '  <UApp><UButton data-test="stock" icon="i-lucide-rocket">Nuxt UI</UButton></UApp>' }),
      "app/examples.vue": page(),
    }),
    init: () => [],
    serve: "nitro",
    css: "app/assets/css/main.css",
    reka: true,
  },
};

const selected = npmOnly ? ["vite-vue"] : process.env.REGISTRY_APPS ? process.env.REGISTRY_APPS.split(",") : Object.keys(apps);
const screenshots = process.env.REGISTRY_SCREENSHOTS ? resolve(process.env.REGISTRY_SCREENSHOTS) : undefined;

async function exec(command, args, cwd, env = {}) {
  try {
    return await run(command, args, { cwd, env: { ...process.env, CI: "1", NUXT_TELEMETRY_DISABLED: "1", ...env }, maxBuffer: 64 * 1024 * 1024 });
  }
  catch (error) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`, { cause: error });
  }
}

// pnpm pack writes each workspace dependency as this checkout's exact version. A release branch has a version that is
// not on npm yet, so the apps install every workspace package that the items reach from this checkout, not from npm.
function workspaceClosure(names) {
  const manifests = new Map();
  for (const part of readdirSync(join(root, "packages"))) {
    const file = join(root, "packages", part, "package.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifests.set(manifest.name, { part, manifest });
  }
  const closure = new Map();
  const queue = [...names];
  while (queue.length > 0) {
    const name = queue.shift();
    if (closure.has(name)) continue;
    const { part, manifest } = manifests.get(name);
    closure.set(name, part);
    // npm installs peers that are not optional, so their exact versions must resolve too.
    const peers = Object.entries(manifest.peerDependencies ?? {}).filter(([peer]) => !manifest.peerDependenciesMeta?.[peer]?.optional);
    for (const [dependency, range] of [...Object.entries(manifest.dependencies ?? {}), ...peers]) {
      if (range.startsWith("workspace:") && manifests.has(dependency)) queue.push(dependency);
    }
  }
  return closure;
}

async function packPreviewPackages(directory) {
  const entries = { "@vite-hub/ui": "diffs", "@vite-hub/comments": "client" };
  for (const [name, entry] of Object.entries(entries)) {
    assert.ok(existsSync(join(root, "packages", name.slice("@vite-hub/".length), `dist/${entry}.js`)), `build ${name} first: the items install it from this checkout`);
  }
  const tarballs = new Map();
  await Promise.all([...workspaceClosure(Object.keys(entries))].map(async ([name, part]) => {
    const destination = join(directory, part);
    await mkdir(destination, { recursive: true });
    await exec("pnpm", ["pack", "--pack-destination", destination], join(root, "packages", part));
    const file = readdirSync(destination).find((entry) => entry.endsWith(".tgz"));
    assert.ok(file, `pnpm pack wrote a tarball for ${name}`);
    tarballs.set(name, { url: `/packs/${part}.tgz`, file: join(destination, file) });
  }));
  return tarballs;
}

function serveRegistry(tarballs = new Map()) {
  return new Promise((done) => {
    const server = createServer((request, response) => {
      const { port } = server.address();
      const requestURL = new URL(request.url ?? "/", "http://localhost");
      const tarball = [...tarballs.values()].find(({ url }) => url === requestURL.pathname);
      if (tarball) {
        response.writeHead(200, { "content-type": "application/gzip" });
        createReadStream(tarball.file).pipe(response);
        return;
      }
      const name = decodeURIComponent(requestURL.pathname.replace(/^\/r\//, ""));
      const file = join(published, name);
      if (!file.startsWith(published) || !existsSync(file)) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      const manifest = readFileSync(file, "utf8").replaceAll("https://vitehub.dev/r/", `http://127.0.0.1:${port}/r/`);
      if (tarballs.size === 0) {
        response.end(manifest);
        return;
      }
      const item = JSON.parse(manifest);
      if (item.dependencies) {
        item.dependencies = item.dependencies.map((dependency) => {
          const name = dependency.split("@", 2).join("@");
          const pack = tarballs.get(name);
          return pack ? `${name}@http://127.0.0.1:${port}${pack.url}` : dependency;
        });
      }
      response.end(JSON.stringify(item));
    });
    server.listen(0, "127.0.0.1", () => done(server));
  });
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };

function serveStatic(directory) {
  return new Promise((done) => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      let file = join(directory, path);
      if (!file.startsWith(directory) || !existsSync(file) || statSync(file).isDirectory()) file = join(directory, "index.html");
      response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
      createReadStream(file).pipe(response);
    });
    server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}/`, stop: () => server.close() }));
  });
}

async function serveNitro(directory) {
  const { createServer: probe } = await import("node:net");
  const port = await new Promise((done) => {
    const server = probe().listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => done(free));
    });
  });
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [join(directory, ".output/server/index.mjs")], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const url = `http://127.0.0.1:${port}/`;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`The Nuxt server stopped:\n${output}`);
    try {
      if ((await fetch(url)).ok) return { url, stop: () => child.kill() };
    }
    catch {}
    await new Promise((wait) => setTimeout(wait, 200));
  }
  child.kill();
  throw new Error(`The Nuxt server did not answer on ${url}:\n${output}`);
}

function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

async function flows({ browser, url, app, theme, width }) {
  const context = await browser.newContext({ colorScheme: theme, viewport: { width, height: 900 }, hasTouch: width < 768, isMobile: width < 768 });
  await context.addInitScript((dark) => {
    document.addEventListener("DOMContentLoaded", () => document.documentElement.classList.toggle("dark", dark));
  }, theme === "dark");
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  const at = `${app} ${theme} ${width}`;
  const shot = async (state) => {
    if (!screenshots) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(screenshots, `${app}-${state}-${theme}-${width}.png`) });
  };
  const closed = () => page.waitForFunction(() => !document.querySelector("[role=dialog], [role=menu]"), undefined, { timeout: 5000 });
  const outline = (locator) => locator.evaluate((element) => getComputedStyle(element).outlineStyle);
  const trapsTab = async (content, name) => {
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press("Tab");
      assert.ok(await content.evaluate((element) => element.contains(document.activeElement)), `${at}: Tab ${step + 1} stays in the ${name}`);
    }
  };
  try {
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("[data-test=examples]").waitFor();
    assert.equal(await page.evaluate(() => window.innerWidth), width, `${at}: layout viewport matches the device`);
    assert.equal(await page.locator("html").evaluate((element) => element.classList.contains("dark")), theme === "dark", `${at}: requested theme is active`);
    await page.evaluate(() => document.fonts.ready);
    await shot("page");

    for (const [own, part] of [["tabs-trigger", "tabs-tab"], ["tabs-content", "tabs-panel"], ["dropdown-menu-trigger", "menu-trigger"], ["sheet-trigger", "drawer-trigger"]]) {
      assert.ok(await page.locator(`[data-slot="${own}"]`).count() > 0, `${at}: ${own} renders`);
      assert.equal(await page.locator(`[data-slot="${part}"]`).count(), 0, `${at}: no ${part} slot replaces ${own}`);
    }

    await page.keyboard.press("Tab");
    assert.notEqual(await outline(page.locator(":focus")), "none", `${at}: the first Tab stop has a focus ring`);
    await shot("focus");
    await page.locator("[data-slot=example-input] [data-slot=input]").first().focus();
    const frame = await page.locator(":focus").evaluate((element) => getComputedStyle(element).boxShadow);
    assert.notEqual(frame, "none", `${at}: the focused input has its frame`);

    const shell = page.locator("[data-slot=example-app-shell]");
    await shell.scrollIntoViewIfNeeded();
    await shell.locator("[data-slot=sidebar-trigger]").click();
    if (width < 768) {
      const sheet = page.locator("[data-slot=sidebar-sheet]");
      await sheet.waitFor();
      await shot("sidebar-open");
      await trapsTab(sheet, "sidebar sheet");
      const deploys = sheet.getByRole("link", { name: "Deploys" });
      await deploys.click({ modifiers: ["ControlOrMeta"] });
      assert.ok(await sheet.isVisible(), `${at}: a modified click leaves the sheet open`);
      await deploys.click();
      await page.waitForURL((next) => next.hash === "#deploys");
      await closed();
    }
    else {
      await shell.locator("[data-slot=sidebar][data-collapsed]").waitFor();
      assert.equal(await shell.locator("[data-slot=sidebar-container]").getAttribute("inert"), null, `${at}: the icon rail stays interactive`);
      await shot("sidebar-collapsed");
      await shell.getByRole("button", { name: "Settings" }).click();
      await shell.getByRole("link", { name: "Domains" }).waitFor();
      assert.equal(await shell.locator("[data-slot=sidebar][data-collapsed]").count(), 0, `${at}: opening a group expands the sidebar`);
    }

    await page.locator("[data-slot=example-dialog] [data-slot=dialog-trigger]").click();
    const dialog = page.locator("[data-slot=dialog-content]");
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((element) => getComputedStyle(element).borderTopWidth), "0px", `${at}: the dialog has no border`);
    await shot("dialog");
    await page.keyboard.press("Escape");
    await closed();

    const sheetTrigger = page.locator("[data-slot=sheet-trigger]");
    await sheetTrigger.click();
    const sheet = page.locator("[data-slot=sheet-content]");
    await sheet.waitFor();
    assert.ok(await sheet.evaluate((element) => element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === "auto"), `${at}: the long sheet scrolls`);
    await shot("sheet");
    await trapsTab(sheet, "sheet");
    await page.keyboard.press("Escape");
    await closed();
    assert.ok(await sheetTrigger.evaluate((element) => element.contains(document.activeElement)), `${at}: Escape gives focus back to the sheet trigger`);

    await page.locator("[data-slot=dropdown-menu-trigger]").click();
    await page.locator("[data-slot=dropdown-menu-content]").waitFor();
    await page.keyboard.press("ArrowDown");
    await shot("menu");
    await page.keyboard.press("Escape");
    await closed();

    await page.locator("[data-slot=example-command] [data-slot=dialog-trigger]").click();
    await page.locator("[data-slot=command-dialog]").waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-slot") === "command-input");
    await page.keyboard.type("dep");
    await shot("command");
    await trapsTab(page.locator("[data-slot=command-dialog]"), "command dialog");
    await page.keyboard.press("Escape");
    if (await page.locator("[data-slot=command-dialog]").count()) await page.keyboard.press("Escape");
    await closed();

    await page.locator("[data-slot=tabs-trigger]", { hasText: "Deploys" }).click();
    await page.locator("[data-slot=tabs-content]", { hasText: "12 deploys" }).waitFor();
    assert.equal(await page.locator("[data-slot=tabs-indicator]").evaluate((element) => getComputedStyle(element).display), "block", `${at}: the tab indicator shows`);
    await page.locator("[data-slot=example-tabs]").scrollIntoViewIfNeeded();
    await shot("tabs");

    await page.locator("[data-slot=example-toast] [data-slot=button]").click();
    const toast = page.locator("[data-slot=toast]");
    await toast.waitFor();
    await page.waitForFunction(() => document.querySelector("[data-slot=toast]")?.getAnimations().length === 0);
    const box = await toast.boundingBox();
    assert.ok(box && box.x >= 8 && box.x + box.width <= width - 8 && box.y + box.height <= 900 - 8, `${at}: the toast stays inside the viewport`);
    await shot("toast");
    await toast.getByRole("button", { name: "Dismiss" }).click();
    await toast.waitFor({ state: "hidden" });

    assert.deepEqual(errors, [], `${at}: no console errors`);
  }
  finally {
    await context.close();
  }
}

async function checkStandaloneSheet({ browser, cwd }) {
  await exec("npx", ["--yes", shadcn, "add", "@vitehub/sheet", "--yes", "--silent"], cwd);
  const path = join(cwd, "src/App.vue");
  const original = await readFile(path, "utf8");
  await writeFile(path, `<script setup lang="ts">
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./components/vitehub/sheet/index.ts";
</script>
<template>
  <Sheet>
    <SheetTrigger>Open standalone sheet</SheetTrigger>
    <SheetContent><SheetTitle>Standalone sheet</SheetTitle></SheetContent>
  </Sheet>
</template>
`);
  try {
    await exec("npm", ["run", "build"], cwd);
    const server = await serveStatic(join(cwd, "dist"));
    try {
      const page = await browser.newPage();
      try {
        await page.goto(server.url);
        await page.getByRole("button", { name: "Open standalone sheet" }).click();
        const styles = await page.locator("[data-slot=sheet-overlay]").evaluate((element) => ({
          background: getComputedStyle(element).backgroundColor,
          themeOverlay: getComputedStyle(element).getPropertyValue("--overlay"),
        }));
        assert.equal(styles.themeOverlay, "", "the stock theme has no overlay token");
        assert.notEqual(styles.background, "rgba(0, 0, 0, 0)", "the backdrop is visible without the ViteHub theme");
        assert.notEqual(await page.getByRole("dialog").evaluate((element) => getComputedStyle(element).boxShadow), "none", "the sheet has a visible edge");
      } finally {
        await page.close();
      }
    } finally {
      server.stop();
    }
  } finally {
    await writeFile(path, original);
  }
}

describe("@vitehub registry install", { concurrency: false }, () => {
  let registry;
  let tarballs = new Map();
  let base;
  let browser;
  const keep = Boolean(process.env.REGISTRY_INSTALL_DIR);

  before(async () => {
    base = process.env.REGISTRY_INSTALL_DIR ? resolve(process.env.REGISTRY_INSTALL_DIR) : await mkdtemp(join(tmpdir(), "vitehub-registry-install-"));
    await mkdir(base, { recursive: true });
    if (npmOnly) registry = await serveRegistry();
    else {
      const pack = join(base, "pack");
      await rm(pack, { force: true, recursive: true });
      tarballs = await packPreviewPackages(pack);
      registry = await serveRegistry(tarballs);
      browser = await chromium.launch();
    }
  });

  after(async () => {
    await browser?.close();
    registry?.close();
    if (!keep && base) await rm(base, { force: true, recursive: true });
  });

  for (const name of selected) {
    const app = apps[name];
    if (!app) throw new Error(`REGISTRY_APPS names an unknown app: ${name}`);

    it(npmOnly ? `${name}: builds the ${stableOnly ? "stable registry" : "code"} examples against published npm packages` : `${name}: installs every item, builds, and renders every example`, { timeout: 15 * 60_000 }, async () => {
      const url = `http://127.0.0.1:${registry.address().port}/r/{name}.json`;
      const cwd = join(base, name);
      await rm(cwd, { force: true, recursive: true });
      for (const [path, content] of Object.entries(app.files(url))) {
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), content);
      }
      if (tarballs.size > 0) {
        // The same URL as the item dependency that the registry serves, so npm accepts the override for a direct dependency.
        const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
        const origin = `http://127.0.0.1:${registry.address().port}`;
        manifest.overrides = { ...manifest.overrides, ...Object.fromEntries([...tarballs].map(([name, { url }]) => [name, origin + url])) };
        await writeFile(join(cwd, "package.json"), JSON.stringify(manifest, null, 2));
      }
      await exec("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], cwd);
      for (const args of app.init(url)) await exec("npx", ["--yes", shadcn, ...args], cwd);
      {
        const config = JSON.parse(await readFile(join(cwd, "components.json"), "utf8"));
        config.registries = { ...config.registries, "@vitehub": url };
        await writeFile(join(cwd, "components.json"), JSON.stringify(config, null, 2));
      }
      if (name === "shadcn-reka") await checkStandaloneSheet({ browser, cwd });
      if (!app.reka) {
        await exec("npx", ["--yes", shadcn, "add", "@vitehub/status", "@vitehub/trace", "--yes", "--overwrite", "--silent"], cwd);
        const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
        assert.equal({ ...manifest.dependencies, ...manifest.devDependencies }["@vite-hub/ui"], undefined, "status and trace add no @vite-hub/ui");
        assert.equal(existsSync(join(cwd, "node_modules/@codemirror")), false, "status and trace install no CodeMirror");
      }
      await exec("npx", ["--yes", shadcn, "add", ...items.map((item) => `@vitehub/${item}`), "--yes", "--overwrite", "--silent"], cwd);

      const installed = join(cwd, existsSync(join(cwd, "app")) ? "app" : "src", "components/vitehub");
      for (const item of items.filter((entry) => entry !== "base" && entry !== "theme")) {
        assert.ok(existsSync(join(installed, item)), `${item} is in ${relative(cwd, installed)}`);
      }
      if (!app.reka) {
        for (const file of filesUnder(installed)) assert.doesNotMatch(await readFile(file, "utf8"), /reka-ui/, relative(cwd, file));
        const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
        assert.equal({ ...manifest.dependencies, ...manifest.devDependencies }["reka-ui"], undefined, "package.json has no reka-ui");
      }

      assert.doesNotMatch(await readFile(join(cwd, app.css), "utf8"), /@layer\s+ui-sdk/, `${app.css} declares no ui-sdk layer`);

      await exec("npm", ["run", "build"], cwd);
      if (npmOnly) return;
      if (app.serve === "nitro") {
        const css = filesUnder(join(cwd, ".output/public/_nuxt")).filter((file) => file.endsWith(".css"));
        const sources = await Promise.all(css.map(async (file) => ({ file, content: await readFile(file, "utf8") })));
        const preflight = sources.filter(({ content }) => content.includes("tailwindcss")).map(({ file }) => file);
        const items = sources.filter(({ content }) => /\[data-slot=["']?dialog-content/.test(content)).map(({ file }) => file);
        assert.ok(items.length > 0, "an item stylesheet is in the build");
        assert.deepEqual(items.filter((file) => preflight.includes(file)), [], "the item stylesheets are in an async chunk, not in the entry CSS");
      }
      const server = app.serve === "static" ? await serveStatic(join(cwd, "dist")) : await serveNitro(cwd);
      const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
      try {
        await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url });
        const page = await context.newPage();
        const errors = [];
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(server.url, { waitUntil: "networkidle" });
        await page.locator("[data-test=examples]").waitFor();

        for (const example of examples) {
          const roots = await page.locator(`[data-slot="${example}"] > *`).evaluateAll((elements) => elements.map((element) => element.getAttribute("data-slot")));
          assert.ok(roots.length > 0, `${example} renders`);
          assert.deepEqual(roots.filter((slot) => !slot), [], `every root in ${example} has a data-slot: ${roots.join(", ")}`);
        }
        assert.equal(await page.locator("[data-slot=status]").count(), 6);
        assert.equal(await page.locator("[data-slot=copy-button]:not([data-slot=example-markdown] *)").count(), 4);
        assert.ok((await page.locator("[data-slot=status-indicator]").first().boundingBox())?.width > 0, "the status dot has a size");
        assert.match(await page.locator("[data-slot=copy-button]").first().evaluate((element) => getComputedStyle(element).display), /^(?:inline-)?flex$/);
        const solid = await page.locator("[data-slot=copy-button][data-variant=solid]").evaluate((element) => {
          const style = getComputedStyle(element);
          return { padding: style.paddingLeft, background: style.backgroundColor };
        });
        assert.notEqual(solid.padding, "0px", "the solid copy button has its padding");
        assert.notEqual(solid.background, "rgba(0, 0, 0, 0)", "the solid copy button has its background");

        const button = page.locator("[data-slot=copy-button]").first();
        await button.click();
        await page.locator("[data-slot=copy-button][data-copied]").first().waitFor();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "pnpm add @vite-hub/ui");

        const bubble = await page.locator("[data-slot=bubble][data-variant=soft] [data-slot=bubble-content]").first().evaluate((element) => {
          const style = getComputedStyle(element);
          return { padding: style.paddingLeft, background: style.backgroundColor };
        });
        assert.notEqual(bubble.padding, "0px", "the soft bubble has its padding");
        assert.notEqual(bubble.background, "rgba(0, 0, 0, 0)", "the soft bubble has its background");
        assert.equal(await page.locator("[data-slot=bubble-content]").evaluateAll((elements) => elements.filter((element) => element.tagName === "BUTTON").length), 1, "the render slot makes a button");
        assert.equal(await page.locator("[data-slot=attachment]").count(), 4);
        assert.equal(await page.getByRole("button", { name: "Remove release-notes.pdf" }).count(), 1);
        const submit = page.locator("[data-slot=example-prompt-input] [data-slot=prompt-input-submit]");
        assert.equal((await submit.boundingBox())?.width, 28, "the send button is 28px wide");
        assert.equal(await submit.isDisabled(), true, "the send button waits for text");
        const textarea = page.locator("[data-slot=example-prompt-input] [data-slot=prompt-input-textarea]");
        await textarea.fill("Hello");
        await textarea.press("Enter");
        await page.getByText("Sent: Hello").waitFor();

        assert.equal(await page.locator("[data-slot=sync-status]").count(), 5);
        assert.equal(await page.locator("[data-slot=connection-status]").count(), 3);
        assert.equal(await page.locator("[data-slot=progress]").count(), 3);
        assert.equal(await page.locator("[data-slot=hold-to-delete]").count(), 2);
        assert.equal(await page.locator("[data-slot=drop-field]").count(), 1);
        assert.equal(await page.locator("[data-slot=avatar-stack]").evaluateAll((stacks) => stacks.filter((stack) => !stack.closest("[data-slot=example-comments]")).length), 3);
        assert.equal(await page.locator("[data-slot=marker]").count(), 4);
        assert.equal(await page.locator("[data-slot=marker-separator]").count(), 1);
        assert.equal(await page.locator("a[data-slot=marker]").count(), 1, "the render slot sets the element of a marker");
        assert.equal(await page.locator("ul[data-slot=motion-list]").count(), 1, "the render slot sets the element of a motion list");
        assert.equal(await page.locator("[data-slot=drop-field]").evaluate((element) => getComputedStyle(element).borderTopStyle), "solid");
        assert.ok((await page.locator("[data-slot=sync-status-indicator]").first().boundingBox())?.width > 0, "the sync dot has a size");
        assert.ok((await page.locator("[data-slot=avatar-stack-item]").first().boundingBox())?.width > 0, "the avatar has a size");
        assert.notEqual(await page.locator("[data-slot=hold-to-delete]").first().evaluate((element) => getComputedStyle(element).paddingLeft), "0px");

        const code = page.locator("[data-slot=example-code-block]");
        assert.equal(await code.locator("[data-slot=code-block]").count(), 2);
        assert.equal(await code.locator("[data-slot=code-block][data-size=sm]").count(), 1);
        assert.equal(await code.locator("[data-slot=code-block-content][data-numbered] [data-slot=code-block-line]").count(), 4);
        assert.equal(await code.locator("[data-slot=code-block-line][data-kind=highlighted]").count(), 1);
        assert.deepEqual(await code.locator("[data-slot=code-block][data-size=sm] [data-slot=code-block-line]").evaluateAll((lines) => lines.map((line) => line.getAttribute("data-kind"))), [null, "removed", "added", null]);
        await page.waitForFunction(() => document.querySelector("[data-slot=example-code-block] [data-slot=code-block-content]")?.innerHTML.includes("--shiki-light"), undefined, { timeout: 15_000 });
        assert.notEqual(await code.locator("[data-slot=code-block-line][data-kind=added]").evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)", "an added line has its tint");
        await code.locator("[data-slot=copy-button]").click();
        await code.locator("[data-slot=copy-button][data-copied]").waitFor();
        assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^export default defineEventHandler/);

        const diff = page.locator("[data-slot=example-code-view] [data-slot=patch-diff]");
        await diff.waitFor();
        await page.waitForFunction(() => document.querySelector("[data-slot=example-code-view] [data-slot=patch-diff]")?.shadowRoot?.textContent?.includes("Hello"), undefined, { timeout: 15_000 });
        assert.ok((await diff.boundingBox())?.height > 40, "the patch diff has a height");

        const tree = page.locator("[data-slot=example-file-tree] [data-slot=file-tree]");
        await tree.waitFor();
        assert.equal(await tree.evaluate((element) => getComputedStyle(element).borderTopStyle), "solid");
        await page.waitForFunction(() => document.querySelector("[data-slot=example-file-tree] [data-slot=file-tree]")?.shadowRoot?.querySelector("[role=tree]"), undefined, { timeout: 15_000 });
        await tree.locator("[data-item-path='package.json']").click();
        await page.locator("[data-slot=example-file-tree-selection]", { hasText: "package.json" }).waitFor();

        const markdown = page.locator("[data-slot=example-markdown] [data-slot=markdown]");
        await markdown.locator("h2", { hasText: "Deploy notes" }).waitFor();
        await markdown.locator(".katex").first().waitFor({ timeout: 15_000 });
        const fence = markdown.locator("[data-slot=code-block]");
        assert.equal(await fence.locator("[data-slot=code-block-title]").textContent(), "server/api/chat.post.ts");
        assert.equal(await fence.locator("[data-slot=code-block-line]").count(), 4);
        await fence.locator("[data-slot=copy-button]").click();
        assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^export default defineEventHandler/);
        await markdown.getByRole("button", { name: "Preview Preview of the deploy" }).click();
        const preview = page.locator("[data-slot=dialog-content][data-markdown-image]");
        await preview.waitFor();
        assert.equal(await preview.evaluate((element) => getComputedStyle(element).position), "fixed");
        await preview.getByRole("button", { name: "Close image preview" }).click();
        await preview.waitFor({ state: "detached" });

        const editor = page.locator("[data-slot=example-markdown-editor]");
        const prose = editor.locator("[data-slot=markdown-editor-content] .ProseMirror");
        await prose.waitFor();
        await prose.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type(" Saved.");
        await editor.locator("[data-slot=example-markdown-editor-output]", { hasText: "Saved." }).waitFor();

        const comments = page.locator("[data-slot=example-comments]");
        const pin = comments.locator("[data-slot=comment-pin]");
        assert.ok((await pin.boundingBox())?.width > 0, "the comment pin has a size");
        await pin.click();
        await comments.locator("[data-slot=comment-pin][data-active]").waitFor();
        await comments.getByRole("button", { name: "Suggest" }).click();
        await comments.locator("[data-slot=example-comments-last]", { hasText: "Suggest" }).waitFor();
        await comments.locator("[data-slot=comment-list-item]", { hasText: "Check the price" }).waitFor();
        assert.notEqual(await comments.locator("[data-slot=comment-filter]").first().evaluate((element) => getComputedStyle(element).paddingLeft), "0px", "the comment filter has its padding");
        assert.equal(await comments.locator("[data-slot=comment-toolbar] [data-slot=comment-icon]").count(), 3);

        const chat = page.locator("[data-slot=example-chat] [data-slot=chat]");
        assert.equal(await chat.locator("[data-slot=chat-message]").count(), 2);
        assert.equal(await chat.locator("[data-slot=message-scroller-viewport][role=region]").count(), 1);
        await chat.locator("[data-slot=markdown] strong", { hasText: "4,000 pages" }).waitFor();
        await chat.locator("[data-slot=prompt-input-textarea]").fill("Show the log");
        await chat.locator("[data-slot=prompt-input-textarea]").press("Enter");
        await chat.locator("[data-slot=chat-message][data-role=user]", { hasText: "Show the log" }).waitFor();
        assert.equal(await page.locator("[data-slot=example-chat-message] [data-slot=chat-message]").count(), 2);
        assert.equal(await page.locator("[data-slot=example-message-parts] [data-slot=message-parts]").count(), 1);
        assert.equal(await page.locator("[data-slot=example-chat-session] [data-slot=chat-session] [data-slot=chat]").count(), 1);

        const tools = page.locator("[data-slot=example-tool-list]");
        assert.equal(await tools.locator("[data-slot=tool-list-disclosure], [data-slot=tool-list-item]").count(), 2);
        await tools.locator("button[data-slot=tool-list-count]").first().click();
        await tools.locator("[data-slot=example-tool-list-selected]", { hasText: "Selected: read_file" }).waitFor();

        const chatApp = page.locator("[data-slot=chat-app]");
        assert.equal(await chatApp.locator("[data-slot=chat-app-sessions] button").count(), 3);
        await chatApp.locator("[data-slot=chat-app-sessions] button").nth(1).click();
        await chatApp.locator("[data-slot=chat-session-title]", { hasText: "Release readiness" }).waitFor();
        assert.equal(await chatApp.locator("[data-slot=chat-session]").count(), 1);

        await page.locator("[data-slot=example-motion-toggle]").click();
        await page.locator("[data-slot=motion-list] li", { hasText: "saved.md" }).waitFor();

        const times = page.locator("[data-slot=example-relative-time]");
        const time = times.locator("time[data-slot=relative-time]");
        assert.equal(await time.count(), 4);
        await times.locator("time[data-slot=relative-time][data-mode=relative]").nth(2).waitFor();
        assert.equal(await times.locator("time[data-slot=relative-time][data-mode=relative]").count(), 3);
        await time.first().hover();
        await page.getByRole("tooltip").filter({ hasText: /\d{4}/ }).waitFor();
        await page.mouse.move(0, 0);

        const search = page.getByRole("textbox", { name: "Filter suppliers" });
        assert.equal(await search.getAttribute("data-slot"), "filter-search-input");
        assert.notEqual(await search.evaluate((element) => getComputedStyle(element).paddingLeft), "0px", "the filter input has its padding");
        await search.fill("suppliers except vak");
        await search.press("Enter");
        await page.locator("[data-slot=filter-search-spinner]").waitFor();
        await page.locator("[data-slot=example-filter-search-shown]", { hasText: "Acme, Nordic Parts" }).waitFor();
        await page.locator("[data-slot=example-filter-search]").getByRole("button", { name: "Clear" }).click();
        assert.equal(await search.inputValue(), "");

        const frame = page.locator("[data-slot=device-frame][data-on]");
        assert.equal(await frame.count(), 1);
        assert.equal(await frame.getByRole("toolbar", { name: "Device" }).count(), 1);
        const framePage = frame.locator("[data-slot=device-frame-page]");
        assert.equal(await framePage.evaluate((element) => element.style.width), "393px");
        await frame.getByRole("button", { name: "Rotate" }).click();
        assert.equal(await framePage.evaluate((element) => element.style.width), "852px");

        const trace = page.locator("[data-slot=example-trace]");
        assert.equal(await trace.locator("[data-slot=trace-line]").count(), 4);
        assert.equal(await trace.locator("[data-slot=trace-line][data-status=error]").count(), 1);
        const traceContent = trace.locator("[data-slot=trace-collapsible-content-inner]");
        assert.equal(await traceContent.isVisible(), true, "the default-open trace part shows its content");
        await trace.locator("[data-slot=trace-collapsible-trigger]").click();
        await traceContent.waitFor({ state: "hidden" });

        const traceRun = page.locator("[data-slot=example-trace-run] [data-slot=trace-run]");
        assert.equal(await traceRun.getAttribute("data-run-status"), "completed");
        await traceRun.locator("[data-slot=trace-collapsible-trigger]").first().click();
        assert.deepEqual(await traceRun.locator("[data-trace-step]").evaluateAll((steps) => steps.map((step) => step.getAttribute("aria-label"))), ["Read the schedule", "Send the digest"]);
        await traceRun.locator("[data-trace-step][aria-label='Send the digest'] [data-slot=trace-collapsible-trigger]").click();
        await traceRun.locator("[data-slot=code-block-content]", { hasText: "team@example.com" }).waitFor();

        const agentSession = page.locator("[data-slot=example-agent-session] [data-slot=agent-session]");
        assert.ok((await agentSession.boundingBox())?.height > 300, "the agent session fills its container");
        assert.equal(await agentSession.locator("[data-slot=agent-session-provider]").innerText(), "Codex");
        assert.equal(await agentSession.locator("[data-slot=agent-session-provider-logo]").count(), 1);
        await agentSession.locator("[data-slot=agent-session-assistant]", { hasText: "I added a footer" }).waitFor();
        await agentSession.getByRole("button", { name: "Open the right panel" }).click();
        await agentSession.locator("[data-slot=agent-session-launcher-item]", { hasText: "Changes" }).click();
        assert.equal(await agentSession.getByRole("tab", { selected: true }).innerText(), "Changes");
        await agentSession.locator("[data-slot=example-agent-session-surface]", { hasText: "Changes" }).waitFor();

        if (screenshots) {
          await mkdir(screenshots, { recursive: true });
          await page.mouse.move(0, 0);
          await page.screenshot({ path: join(screenshots, `${name}.png`), fullPage: true });
        }
        assert.deepEqual(errors, [], "no console errors");
        for (const theme of ["light", "dark"]) for (const width of [390, 1280]) await flows({ browser, url: server.url, app: name, theme, width });
      }
      finally {
        await context.close();
        server.stop();
      }
    });
  }
});
