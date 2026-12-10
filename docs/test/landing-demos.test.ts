import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { toRawMarkdown } from "@vite-hub/docs/server";
import { H3 } from "h3";
import { array, parse, record, string } from "valibot";
import { describe, expect, it } from "vitest";
import { MAX_DEMO_MS, MAX_DEMO_TABS, demoPanes, demoState, demoTabs, isLandingDemoName, landingDemos, lastStepAt, loadLandingDemo, rowAt, rowStates } from "../app/utils/landing-demo";
import type { DemoStep, ResultRow, RowPatch } from "../app/utils/landing-demo";
import { queueFrame, queuePlan } from "../app/utils/landing-demo/queue";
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
    expect(keys).toHaveLength(33);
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

  it("includes both Sync files in plain Markdown", () => {
    const raw = toRawMarkdown(expandLandingDemos(pageOf("sync")));
    for (const { code } of landingDemos.sync.files) expect(raw).toContain(code);
  });

  it("highlights the delayed send when the reminder route replies", () => {
    const spec = landingDemos.queue;
    const plan = queuePlan(spec);
    const reminder = plan.jobs.find((job) => spec.routes[job.route]?.path === "POST /api/reminder")!;
    const { at, tabs } = demoTabs(spec);
    const [tab, line] = at[queueFrame(spec, plan, reminder.req).lines[0]!]!;
    expect(tabs[tab]).toMatchObject({ kind: "file", path: "server/api/reminder.post.ts" });
    expect(spec.files[tab]?.code.split("\n")[line]).toContain("{ delay: '10m' }");
    const visit = plan.visits.find(({ job }) => job === reminder)!;
    expect(visit.ready).toBeGreaterThan(visit.entry);
    expect(queueFrame(spec, plan, visit.ready - 1).jobs[plan.jobs.indexOf(reminder)]?.state).toBe("waiting");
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

  it.each(keys)("%s: plays in 6 seconds or less and writes plain captions", (key) => {
    const spec = landingDemos[key];
    expect(spec.type === "queue" ? queuePlan(spec).end : lastStepAt(spec)).toBeLessThanOrEqual(MAX_DEMO_MS);
    expect(JSON.stringify(spec)).not.toMatch(/\u2014/);
  });

  it.each(keys)("%s: patches only items of its result", (key) => {
    const spec = landingDemos[key];
    if (spec.type === "queue") return;
    const ids = new Set(spec.type === "chat" ? spec.messages.map((item) => item.id) : spec.type === "pins" ? spec.surfaces.flatMap((surface) => surface.lines.map((line) => line.id)) : spec.rows.map((row) => row.id));
    for (const step of spec.steps) for (const id of Object.keys(step.set ?? {})) expect(ids.has(id), `${key}: step at ${step.at} patches ${id}`).toBe(true);
  });
});

describe("landing demo row patches", () => {
  const row: ResultRow = { id: "s2", req: "02.send-welcome", status: "wait" };
  const steps: DemoStep<RowPatch>[] = [
    { at: 1000, show: "s2", set: { s2: { status: "failed", tone: "err", body: "attempt 1" } } },
    { at: 2000, set: { s2: { status: "ok", tone: "ok", body: "attempt 2 · { welcomeSent: true }", note: "The host ran the step again." } } },
  ];

  it("plays a row from an error to ok", () => {
    expect(rowAt(row, demoState(steps, 0))).toEqual(row);
    expect(rowAt(row, demoState(steps, 1500))).toMatchObject({ status: "failed", tone: "err", body: "attempt 1" });
    expect(rowAt(row, demoState(steps, 1500)).note).toBeUndefined();
    expect(rowAt(row, demoState(steps, 2000))).toMatchObject({ status: "ok", tone: "ok", note: "The host ran the step again." });
  });

  it("shows the last state on the final frame", () => {
    expect(rowAt(row, demoState(steps, Number.POSITIVE_INFINITY))).toEqual({ ...row, status: "ok", tone: "ok", body: "attempt 2 · { welcomeSent: true }", note: "The host ran the step again." });
  });

  it("lists every state of the row, so the frame can keep the size of the largest", () => {
    const states = rowStates(row, steps);
    expect(states.map((state) => state.status)).toEqual(["wait", "failed", "ok"]);
    expect(states.at(-1)).toEqual(rowAt(row, demoState(steps, Number.POSITIVE_INFINITY)));
    expect(rowStates({ id: "other", req: "x" }, steps)).toHaveLength(1);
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
});
