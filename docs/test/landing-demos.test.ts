import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { toRawMarkdown } from "@vite-hub/docs/server";
import { H3 } from "h3";
import { array, parse, record, string } from "valibot";
import { describe, expect, it } from "vitest";
import { MAX_DEMO_TABS, demoFinal, demoHosts, demoItemIds, demoItems, demoPanes, demoSurfaceLabel, demoTabs, isLandingDemoName, landingDemos, loadLandingDemo } from "../app/utils/landing-demo";
import { expandLandingDemos } from "../modules/vitehub-docs/landing-demo-markdown";
import landingDemoHighlightHandler from "../server/api/_docs/landing-demo/[name].get";

const docsRoot = resolve(import.meta.dirname, "../content/docs");
const keys = Object.keys(landingDemos) as (keyof typeof landingDemos)[];
const pageOf = (key: string) => readFileSync(resolve(docsRoot, key, "index.md"), "utf8");

function treeFiles(page: string): Map<string, Set<string>> {
  const files = new Map<string, Set<string>>();
  for (const tree of page.matchAll(/^::code-tree\b[^\n]*\n([\s\S]*?)^::\s*$/gm)) {
    for (const block of tree[1]!.matchAll(/^\s*```\w*\s*\[([^\]]+)\][^\n]*\n([\s\S]*?)^\s*```\s*$/gm)) {
      const lines = files.get(block[1]!) ?? new Set<string>();
      for (const line of block[2]!.split("\n")) lines.add(line.trim());
      files.set(block[1]!, lines);
    }
  }
  return files;
}

describe("landing demos", () => {
  it("has one demo for each primitive landing page that names one, and no page names a demo of another page", () => {
    const pages = readdirSync(docsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const named = pages.filter((page) => {
      try {
        return pageOf(page).includes(":landing-demo{");
      }
      catch {
        return false;
      }
    });
    expect(named.sort()).toEqual([...keys].sort());
    expect(keys).toHaveLength(41);
  });

  it.each(keys)("%s: is the demo of its own landing page", (key) => {
    expect(landingDemos[key].key).toBe(key);
    expect(pageOf(key)).toContain(`:landing-demo{name="${key}"}`);
  });

  it.each(keys)("%s: shows at most 3 file tabs", (key) => {
    expect(demoTabs(landingDemos[key]).tabs.length).toBeLessThanOrEqual(MAX_DEMO_TABS);
  });

  it.each(keys)("%s: omits the demo directive from plain Markdown", (key) => {
    expect(toRawMarkdown(expandLandingDemos(pageOf(key)))).not.toContain(":landing-demo");
  });

  it("omits the i18n hero props but keeps the agent setup command", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("i18n")));
    expect(raw).not.toContain("install: >-");
    expect(raw).toContain(`vitehub add i18n --option 'i18n.locales=["en","es"]'`);
  });

  it.each(["sync", "rate-limit"] as const)("%s: keeps the demo files and setup in plain Markdown", (key) => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf(key)));
    const { tabs } = demoTabs(landingDemos[key]);
    for (const { path, code } of demoPanes(tabs)) {
      expect(raw).toContain(`[${path}]\n${code}\n\`\`\``);
    }
  });

  it.each(["gateways", "forge", "auth", "forms", "browser", "sandbox"] as const)("includes the %s demo files in plain Markdown", (key) => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf(key)));
    for (const { path, code } of landingDemos[key].files) {
      expect(raw).toContain(`[${path}]\n${code}\n\`\`\``);
    }
  });

  it("includes the Database demo route, schema, and host configs in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("database")));
    for (const { path, code } of demoPanes(demoTabs(landingDemos.database).tabs)) {
      expect(raw).toContain(`\`\`\`ts [${path}]\n${code}\n\`\`\``);
    }
  });

  it("includes the Webhooks Definition, sender, and env setup in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("webhooks")));
    expect(raw).toContain("```ts [server/webhooks/t3.ts]\nimport { defineWebhook }");
    expect(raw).toContain("```ts [server/comments.ts]\nimport { defineComments }");
    expect(raw).toContain("await sendWebhook('t3'");
    expect(raw).toContain("```sh [.env]\nT3_WEBHOOK_URL=https://example.com/hooks/vitehub\nT3_WEBHOOK_SECRET=...\n```");
  });

  it("includes the Shell demo files in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("shell")));
    for (const { path, code } of landingDemos.shell.files) {
      expect(raw).toContain(`[${path}]\n${code}`);
    }
  });

  it("keeps Forge host setup and the git/gh example link in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("forge")));
    expect(raw).toContain("```sh [.env]");
    expect(raw).toMatch(/^\| Cloudflare Workers \|[^\n]*`VITEHUB_GITHUB_PRIVATE_KEY`/m);
    expect(raw).toContain("/docs/forge/server-api#give-a-token-to-git-or-gh");
  });

  it("labels the Sandbox Task manifest as JSON in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("sandbox")));
    expect(raw).toContain("```json [server/sandbox-tasks/pixels/package.json]");
  });

  it("includes the Email route, template, and Resend configs in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("email")));
    expect(raw).toContain("```ts [server/api/welcome.post.ts]");
    expect(raw).toContain("```md [server/emails/welcome.md]");
    for (const { code } of landingDemos.email.files) expect(raw).toContain(code);
    expect(raw).toContain(`\`\`\`ts [vite.config.ts]\n${landingDemos.email.config?.vite}`);
    expect(raw).toContain(`\`\`\`ts [nuxt.config.ts]\n${landingDemos.email.config?.nuxt}`);
  });

  it("includes the runnable Daemon example in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("daemon")));
    expect(raw).toContain(`\`\`\`ts [server/daemons/stream-reader.ts]\n${landingDemos.daemon.files[0]!.code}\n\`\`\``);
  });

  it("includes the copyable Realtime example in the demo tabs and plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("realtime")));
    const { tabs } = demoTabs(landingDemos.realtime);
    expect(tabs.map((tab) => tab.kind === "file" ? tab.path : tab.kind)).toEqual([
      "server/realtime/docs.ts",
      "src/App.vue",
      "server/workspaces/docs.ts",
    ]);
    expect(tabs[1]).toMatchObject({ kind: "file", code: expect.stringContaining('v-for="person in people"') });
    for (const { path, code } of landingDemos.realtime.files) {
      expect(raw).toContain(`[${path}]`);
      expect(raw).toContain(code);
    }
  });

  it("keeps Device setup, browser support, and demo files in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("device")));
    expect(raw).toContain("/docs/device/get-started#name-the-account");
    expect(raw).toContain("| Device | IndexedDB | Memory only | Any host |");
    for (const { code } of landingDemos.device.files) expect(raw).toContain(code);
    expect(raw).toContain(landingDemos.device.config!.nuxt);
    expect(raw).toContain(landingDemos.device.config!.vite);
  });

  it("includes the Schedule definition and both framework configs in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("schedule")));
    const { files, config } = landingDemos.schedule;
    for (const { path, code } of [
      ...files,
      { path: "nuxt.config.ts", code: config!.nuxt },
      { path: "vite.config.ts", code: config!.vite },
    ]) {
      expect(raw).toContain(`\`\`\`ts [${path}]\n${code}\n\`\`\``);
    }
  });

  it("includes the Workflow definition and start route in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("workflow")));
    for (const { path, code } of landingDemos.workflow.files) {
      expect(raw).toContain(`\`\`\`ts [${path}]\n${code}\n\`\`\``);
    }
  });

  it("shows only requests handled by the Database demo POST route", () => {
    expect(landingDemos.database.rows.map((row) => row.req.split(" · ")[0])).toEqual([
      "POST /api/notes",
      "POST /api/notes",
    ]);
    expect(landingDemos.database.files.map((file) => file.path)).toContain("server/api/notes.post.ts");
  });

  it("shows the delayed reminder as its own step, with the line that delays it", () => {
    const spec = landingDemos.queue;
    const { at, tabs } = demoTabs(spec);
    const reminder = demoItems(spec).find((item) => item.id === "cy")!;
    expect(spec.rows.find((row) => row.id === "cy")?.who).toBe("10 minutes later");
    const send = demoItems(spec).find((item) => item.id === "reminder")!;
    const [tab, line] = at[send.lines[0]!]!;
    expect(tabs[tab]).toMatchObject({ kind: "file", path: "server/api/reminder.post.ts" });
    expect(spec.files[tab]?.code.split("\n")[line]).toContain("{ delay: '10m' }");
    expect(reminder.lines.length).toBeGreaterThan(0);
  });

  const pathsOutsideDemo: Record<string, string[]> = {
    analytics: ["server/api/analytics/funnel.get.ts"],
    channels: ["server/api/build-finished.post.ts"],
    content: ["server/content.ts"],
    device: ["src/session.ts"],
    gateways: ["receipt.ts"],
    logs: ["app/utils/save-order.ts"],
    mcp: ["server/mcp/tools/share_drop.ts"],
    quotas: ["server/api/publish.post.ts"],
    "rate-limit": ["server/api/og.get.ts", "server/api/tutor.post.ts"],
    schedule: ["server/api/reminders.post.ts"],
    search: ["server/api/posts.post.ts"],
    "web-push": ["src/notifications.ts"],
  };

  it.each(keys)("%s: the steps show lines of the demo files, in their order", (key) => {
    const panes = demoPanes(demoTabs(landingDemos[key]).tabs);
    const steps = pageOf(key).match(/^::how-it-works\n([\s\S]*?)^::$/m)?.[1] ?? "";
    const outside: string[] = [];
    for (const [, path, code] of steps.matchAll(/^```(?!(?:ba)?sh\b)\w+ \[([^\]]+)\][^\n]*\n([\s\S]*?)\n```$/gm)) {
      const file = panes.find((pane) => pane.path === path)?.code.split("\n").map((line) => line.trim());
      if (!file) {
        outside.push(path!);
        continue;
      }
      let from = 0;
      for (const line of code!.split("\n").map((item) => item.trim())) {
        const at = file.indexOf(line, from);
        expect(at, `${path} has no line ${line} after line ${from}`).toBeGreaterThanOrEqual(0);
        from = at + 1;
      }
    }
    expect(outside).toEqual(pathsOutsideDemo[key] ?? []);
  });

  it.each(keys)("%s: lights only lines of the page's code", (key) => {
    const spec = landingDemos[key];
    const tree = treeFiles(pageOf(key));
    const { at } = demoTabs(spec);
    let index = 0;
    for (const excerpt of spec.code) {
      const own = spec.files.find((file) => file.path === excerpt.path);
      for (const line of excerpt.lines) {
        expect(at[index]?.[1], `${key}: ${excerpt.path}: ${line}`).toBeGreaterThanOrEqual(0);
        const source = tree.get(excerpt.path) ?? new Set(own?.code.split("\n").map((item) => item.trim()));
        expect(source.has(line.trim()), `${key}: ${excerpt.path} has no line ${line}`).toBe(true);
        index += 1;
      }
    }
  });

  it.each(keys)("%s: writes plain captions", (key) => {
    expect(JSON.stringify(landingDemos[key])).not.toMatch(/\u2014/);
  });

  it.each(keys)("%s: opens a marked line for each result linked to code", (key) => {
    const spec = landingDemos[key];
    const { at, tabs } = demoTabs(spec);
    const items = demoItems(spec, at);
    expect(items[0]?.primary).toBeDefined();
    for (const item of items) {
      const places = item.lines.map((line) => at[line]);
      for (const place of places) expect(place?.[1] ?? -1, item.id).toBeGreaterThanOrEqual(0);
      if (places.length > 0) expect(places, item.id).toContainEqual(item.primary);
      if (new Set(places.map((place) => place?.[0])).size > 1) {
        expect(tabs[item.primary![0]]).toMatchObject({ kind: "file", path: spec.primaryFiles?.[item.id] });
      }
    }
  });

  it.each(keys)("%s: lists every host once and marks unsupported hosts", (key) => {
    const hosts = demoHosts(key, landingDemos[key]);
    expect(hosts).toHaveLength(landingDemos[key].hosts.length + landingDemos[key].off.length);
    expect(new Set(hosts.map((host) => host.host)).size).toBe(hosts.length);
    for (const host of landingDemos[key].off) expect(hosts.find((row) => row.host === host)?.status).toBe("not supported");
  });

  it.each(keys)("%s: patches only items of its result", (key) => {
    const spec = landingDemos[key];
    const ids = new Set(demoItemIds(spec));
    for (const [index, step] of spec.steps.entries()) for (const id of Object.keys(step.set ?? {})) expect(ids.has(id), `${key}: step ${index + 1} patches ${id}`).toBe(true);
  });
});

describe("landing demo final state", () => {
  it("shows the last state of every item at once", () => {
    const final = demoFinal([
      { show: "s2", set: { s2: { status: "failed", body: "attempt 1" } } },
      { set: { s2: { status: "ok", note: "The host ran the step again." } } },
    ]);
    expect(final.shown).toEqual(new Set(["s2"]));
    expect(final.patches.get("s2")).toEqual({ status: "ok", body: "attempt 1", note: "The host ran the step again." });
  });

  it("gives a step without hot the items of the step before", () => {
    const spec = { ...landingDemos.kv, steps: [{ line: 0, hot: "get1" }, { line: 2 }, { line: [3, 4], hot: "put" }] };
    expect(demoItems(spec).map(({ id, lines }) => ({ id, lines }))).toEqual([{ id: "get1", lines: [0, 2] }, { id: "put", lines: [3, 4] }]);
  });

  it.each([
    ["kv", "get2", "server/api/settings.get.ts", "await kv.get"],
    ["source", "intro", "server/api/intro.get.ts", "await useSource"],
    ["source", "articles", "server/collections/articles.ts", "access: 'public'"],
    ["database", "bad", "server/api/notes.post.ts", "readValidatedBody"],
  ] as const)("opens the code for %s/%s in %s", (key, id, path, source) => {
    const spec = landingDemos[key];
    const { tabs, at } = demoTabs(spec);
    const item = demoItems(spec, at).find((candidate) => candidate.id === id);
    expect(item?.primary).toBeDefined();
    const [tab, line] = item!.primary!;
    expect(tabs[tab]).toMatchObject({ kind: "file", path });
    expect(spec.files[tab]?.code.split("\n")[line]).toContain(source);
    if (id === "articles") expect(item?.lines.every((index) => at[index]?.[0] === tab)).toBe(true);
  });

  it("names groups with both their title and their reader or device", () => {
    expect(landingDemos.realtime.surfaces.map(demoSurfaceLabel)).toEqual(["welcome.md · Ada", "welcome.md · Ben"]);
    expect(landingDemos.sync.surfaces.map(demoSurfaceLabel)).toEqual(["/todos · Phone · offline", "/todos · Laptop"]);
    expect(demoSurfaceLabel({ title: "Result" })).toBe("Result");
  });

  it("uses catalog defaults unless the example needs extra setup", () => {
    expect(demoHosts("kv", landingDemos.kv).map((host) => [host.host, host.status])).toEqual([
      ["Node, Docker", "default"],
      ["Cloudflare", "default"],
      ["Vercel", "default"],
      ["Netlify", "needs configuration"],
      ["Deno", "default"],
    ]);
    expect(demoHosts("database", landingDemos.database).find((host) => host.host === "Vercel")?.status).toBe("needs configuration");
    expect(demoHosts("queue", landingDemos.queue)).toContainEqual({ host: "Netlify", provider: "Async Workloads", status: "needs configuration" });
    expect(demoHosts("queue", landingDemos.queue).filter((host) => host.status === "not supported").map((host) => host.host)).toEqual(["Deno"]);
    expect(demoHosts("realtime", landingDemos.realtime).map(({ host, status }) => [host, status])).toEqual([
      ["Cloudflare", "default"],
      ["Node, Docker", "needs configuration"],
      ["Vercel", "needs configuration"],
      ["Netlify", "not supported"],
      ["Deno", "not supported"],
    ]);
    expect(demoHosts("rate-limit", landingDemos["rate-limit"]).find((host) => host.host === "Cloudflare")?.status).toBe("default");
    expect(demoHosts("schedule", landingDemos.schedule).find((host) => host.host === "Cloudflare")?.status).toBe("default");
    expect(demoHosts("workflow", landingDemos.workflow).find((host) => host.host === "Node, Docker")?.status).toBe("default");
    for (const key of ["agents", "channels", "webhooks"] as const) {
      expect(demoHosts(key, landingDemos[key]).find((host) => host.host === "Node, Docker")?.status).toBe("needs configuration");
    }
    expect(demoHosts("shell", landingDemos.shell).every((host) => host.status === "default")).toBe(true);
    expect(demoHosts("docs-site", landingDemos["docs-site"]).every((host) => host.status === undefined)).toBe(true);
  });
});

describe("landing demo lazy loader and highlight endpoint", () => {
  it("loads each demo spec lazily and matches the eager registry", async () => {
    expect(isLandingDemoName("kv")).toBe(true);
    expect(isLandingDemoName("missing-demo")).toBe(false);
    for (const key of keys) {
      expect(await loadLandingDemo(key)).toBe(landingDemos[key]);
    }
  });

  it("serves highlighted pane lines from /api/_docs/landing-demo/:name and rejects unknown demos", async () => {
    const app = new H3().get("/api/_docs/landing-demo/:name", landingDemoHighlightHandler);
    const panes = demoPanes(demoTabs(landingDemos.kv).tabs);

    const response = await app.fetch(new Request("https://vitehub.dev/api/_docs/landing-demo/kv.json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const payload = parse(record(string(), array(string())), await response.json());
    expect(Object.keys(payload)).toEqual(panes.map((pane) => pane.id));
    for (const pane of panes) {
      expect(payload[pane.id]).toHaveLength(pane.code.split("\n").length);
      expect(payload[pane.id]!.join("")).toContain("<span style=");
    }

    const bare = await app.fetch(new Request("https://vitehub.dev/api/_docs/landing-demo/kv"));
    expect(bare.status).toBe(200);
    expect(await bare.json()).toEqual(payload);

    const missing = await app.fetch(new Request("https://vitehub.dev/api/_docs/landing-demo/missing.json"));
    expect(missing.status).toBe(404);
  });

  it("keeps LandingDemo free of static spec barrel and client Shiki imports", () => {
    const component = readFileSync(resolve(import.meta.dirname, "../app/components/content/LandingDemo.vue"), "utf8");
    const runtime = readFileSync(resolve(import.meta.dirname, "../app/utils/landing-demo/runtime.ts"), "utf8");
    expect(component).not.toMatch(/from\s+["']~\/utils\/highlight["']/);
    expect(component).not.toMatch(/from\s+["']~\/utils\/landing-demo["']/);
    expect(component).not.toContain("shiki");
    expect(runtime).not.toMatch(/^import\s+\w+\s+from\s+["']\.\/specs\//m);
  });

  it("keeps LandingDemo still until the reader picks a step", () => {
    const component = readFileSync(resolve(import.meta.dirname, "../app/components/content/LandingDemo.vue"), "utf8");
    expect(component).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|IntersectionObserver|@keyframes|animation:/);
    expect(component).toContain('aria-live="polite"');
  });
});
