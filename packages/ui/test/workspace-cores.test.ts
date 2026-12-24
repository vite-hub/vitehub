import { afterEach, describe, expect, it, vi } from "vitest";
import { connectProviderLabel, createConnectStore, defaultState } from "../src/internal/workspace-connect-core.ts";
import {
  barActions, changedFiles, clampStep, createWorkspaceLinks, createWorkspaceSession, firstSelection, gateState, groupExamples, shareLink,
  sidebarActions, watchWorkspaceDevice, workspaceLayout, workspaceShown, type WorkspaceConfirm, type WorkspaceExample, type WorkspaceFiles,
  type WorkspaceLink, type WorkspaceLinksHost, type WorkspaceSessionHost,
} from "../src/internal/workspace-core.ts";
import { canRunLocally, detectUnsupportedBrowser, localCommand, localDirectory, readManager, workspaceLanguage } from "../src/internal/workspace-parts-core.ts";
import { isInside, join, previewScript, readLocation } from "../src/internal/workspace-preview-core.ts";
import { createRenderRun, issueLocation, renderRunState, renderRunTabs, type RenderRunState } from "../src/internal/workspace-render-core.ts";
import { activeTab, filesLimit, readSplits, selectedTabEntry, separatorKey, separatorRange, shellTabEntries, withSplit, writeSplits } from "../src/internal/workspace-shell-core.ts";
import { connectedProviders, createBootQueue, keepsExample, snapshotMatch, webContainerRunState, webContainerTabs } from "../src/internal/workspace-web-container-core.ts";

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const manifest = (extra: object = {}) => JSON.stringify({ name: "a", dependencies: { vite: "1" }, scripts: { dev: "vite" }, ...extra });
const alpha: WorkspaceExample = { id: "alpha", label: "Alpha", files: { "b.ts": "b", "a.ts": "a" } };
const beta: WorkspaceExample = { id: "beta", label: "Beta", group: "More", open: "main.ts", files: { "main.ts": "m", "lib.ts": "l" } };

function memoryStorage(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  return { items, getItem: (key: string) => items.get(key) ?? null, removeItem: (key: string) => void items.delete(key), setItem: (key: string, value: string) => void items.set(key, value) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("workspace core", () => {
  it("lists edited files, groups examples, and picks the first file", () => {
    expect(changedFiles({ a: "1", b: "2" }, { a: "1", b: "3", c: "4" })).toEqual(["b", "c"]);
    expect(groupExamples([beta, alpha]).map(item => [item.group, item.examples.map(example => example.id)])).toEqual([[undefined, ["alpha"]], ["More", ["beta"]]]);
    expect(firstSelection(undefined, alpha, alpha.files ?? {})).toBe("a.ts");
    expect(firstSelection("lib.ts", beta, beta.files ?? {})).toBe("lib.ts");
    expect(firstSelection("gone.ts", beta, beta.files ?? {})).toBe("main.ts");
    expect(firstSelection("toString", { ...beta, open: "constructor" }, beta.files ?? {})).toBe("lib.ts");
  });

  it("decides the layout, the step, the gate, and the actions", () => {
    expect([workspaceLayout(0, undefined), workspaceLayout(2, undefined), workspaceLayout(2, "side"), workspaceLayout(0, "top")]).toEqual(["side", "guide-top", "guide-side", "guide-top"]);
    expect([clampStep(-1, 3), clampStep(9, 3), clampStep(1, 0)]).toEqual([0, 2, 0]);
    expect([gateState("pending", true), gateState("phone", false), gateState("desktop", false), gateState("tablet", true)]).toEqual(["pending", "phone", "unsupported", "tablet"]);
    const shown = { desktop: true, requested: false, session: true, supported: true };
    expect(workspaceShown({ ...shown, device: "tablet" })).toBe(false);
    expect(workspaceShown({ ...shown, device: "tablet", requested: true })).toBe(true);
    expect(workspaceShown({ ...shown, desktop: false, device: "phone" })).toBe(true);
    expect(sidebarActions(true, true)).toEqual(["reset", "run-locally", "download", "copy-link"]);
    const run = { label: "Restart", onSelect() {} };
    const actions = { local: true, onCopyLink() {}, onDownload() {}, onLocal() {}, run: [run], share: true };
    expect(barActions({ ...actions, sidebar: false }).map(item => item.label)).toEqual(["Run locally", "Download", "Copy link", "Restart"]);
    expect(barActions({ ...actions, sidebar: true })).toEqual([run]);
  });

  it("reports the device and stops", () => {
    const lists = new Map<string, { matches: boolean, listeners: Set<() => void> }>();
    vi.stubGlobal("window", { matchMedia: (query: string) => {
      const list = { listeners: new Set<() => void>(), matches: query.includes("48rem") };
      lists.set(query, list);
      return { ...list, addEventListener: (_: string, fn: () => void) => list.listeners.add(fn), removeEventListener: (_: string, fn: () => void) => list.listeners.delete(fn), get matches() { return list.matches; } };
    } });
    const seen: string[] = [];
    const stop = watchWorkspaceDevice(device => seen.push(device));
    const desktop = lists.get("(min-width: 64rem)");
    if (!desktop) throw new Error("no desktop query");
    desktop.matches = true;
    for (const listener of desktop.listeners) listener();
    expect(seen).toEqual(["tablet", "desktop"]);
    stop();
    expect([...lists.values()].map(list => list.listeners.size)).toEqual([0, 0]);
  });

  function session(edited: string[], keeps = true) {
    const calls: string[] = [];
    let confirm: WorkspaceConfirm | undefined;
    const host: WorkspaceSessionHost = {
      ask: (next) => { confirm = next; calls.push(`ask:${next.title}:${next.label}`); },
      edited: () => edited,
      example: () => alpha,
      examples: () => [alpha, beta],
      files: () => ({ "a.ts": "edited" }),
      keeps: () => keeps,
      open: async (example, files) => { calls.push(`open:${example.id}:${Object.keys(files).join(",")}`); },
      opened: (example, path) => { calls.push(`opened:${example.id}:${path}`); },
      remount: (example) => { calls.push(`remount:${example.id}`); },
      resetFiles: () => files => ({ ...files, "kept.ts": "k" }),
      restore: (link) => { calls.push(`restore:${link.example.id}`); },
    };
    return { calls, confirm: () => confirm, session: createWorkspaceSession(host) };
  }

  it("opens an example at once without edits, and asks first with edits", async () => {
    const clean = session([]);
    clean.session.pick("alpha");
    clean.session.pick("missing");
    expect(clean.calls).toEqual([]);
    clean.session.pick("beta");
    await settle();
    expect(clean.calls).toEqual(["opened:beta:main.ts", "open:beta:main.ts,lib.ts"]);

    const dirty = session(["a.ts"]);
    dirty.session.pick("beta");
    expect(dirty.calls).toEqual(["ask:Open the Beta example?:Replace files"]);
    dirty.confirm()?.action();
    await settle();
    expect(dirty.calls.slice(1)).toEqual(["opened:beta:main.ts", "open:beta:main.ts,lib.ts"]);
  });

  it("resets with the files of the reset prop, offers a link, and starts a new session when the run cannot keep the example", async () => {
    const dirty = session(["a.ts"]);
    dirty.session.reset();
    expect(dirty.calls).toEqual(["ask:Discard your changes to the Alpha example?:Discard changes"]);
    dirty.confirm()?.action();
    await settle();
    expect(dirty.calls.slice(1)).toEqual(["opened:alpha:a.ts", "open:alpha:a.ts,kept.ts"]);
    dirty.session.offer({ example: beta, files: {} });
    expect(dirty.calls.at(-1)).toBe("ask:Open the shared files on the Beta example?:Replace files");

    const other = session([], false);
    other.session.pick("beta");
    other.session.offer({ example: beta, files: {} });
    expect(other.calls).toEqual(["remount:beta", "restore:beta"]);
  });

  async function links(hash: string, state: { share?: boolean, started?: boolean, visible?: boolean } = {}) {
    const calls: string[] = [];
    const listeners = new Set<() => void>();
    const page = { hash };
    vi.stubGlobal("location", page);
    vi.stubGlobal("window", { addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn) });
    const show = (name: string, link: WorkspaceLink) => { calls.push(`${name}:${link.example.id}:${JSON.stringify(link.files)}`); };
    const host: WorkspaceLinksHost = {
      bootFirst: () => { calls.push("bootFirst"); },
      examples: () => [alpha, beta],
      invalid: (value) => { calls.push(`invalid:${value}`); },
      offer: link => show("offer", link),
      open: link => show("open", link),
      share: () => state.share ?? true,
      started: () => state.started ?? false,
      visible: () => state.visible ?? false,
    };
    return { calls, links: createWorkspaceLinks(host), listeners, page, state };
  }
  async function hashOf(example: WorkspaceExample, files: WorkspaceFiles) {
    const shared = await shareLink(example, files, { origin: "https://example.test", pathname: "/play" });
    if (!("url" in shared)) throw new Error(shared.problem);
    return new URL(shared.url).hash;
  }

  it("makes a share link, and refuses one that is too long", async () => {
    expect(await hashOf(beta, { "main.ts": "changed", "lib.ts": "l" })).toMatch(/^#.+/);
    let noise = "";
    for (let seed = 1, index = 0; index < 60_000; index++) {
      seed = (seed * 48271) % 2147483647;
      noise += String.fromCharCode(33 + seed % 90);
    }
    expect(await shareLink(beta, { "main.ts": noise }, { origin: "https://example.test", pathname: "/play" })).toEqual({ problem: expect.stringContaining("Download the files instead.") });
  });

  it("restores the files of a link at the start, and boots the first example without one", async () => {
    const files = { "main.ts": "changed", "lib.ts": "l" };
    const linked = await links(await hashOf(beta, files));
    const stop = linked.links.connect();
    await vi.waitFor(() => expect(linked.calls).toEqual([`open:beta:${JSON.stringify(files)}`]));
    expect(linked.listeners.size).toBe(1);
    stop();
    expect(linked.listeners.size).toBe(0);

    const plain = await links("");
    plain.links.connect();
    await vi.waitFor(() => expect(plain.calls).toEqual(["invalid:false", "bootFirst"]));

    const off = await links(await hashOf(beta, files), { share: false });
    off.links.connect();
    await vi.waitFor(() => expect(off.calls).toEqual(["invalid:false", "bootFirst"]));
    expect(off.listeners.size).toBe(0);
  });

  it("follows the hash: it asks a visible session, and drops a link that the reader overtook", async () => {
    const files = { "main.ts": "changed", "lib.ts": "l" };
    const hash = await hashOf(beta, files);
    const followed = await links("", { started: true, visible: true });
    followed.links.connect();
    await vi.waitFor(() => expect(followed.calls).toEqual(["invalid:false", "bootFirst"]));
    followed.page.hash = hash;
    for (const listener of followed.listeners) listener();
    await vi.waitFor(() => expect(followed.calls.at(-1)).toBe(`offer:beta:${JSON.stringify(files)}`));
    followed.state.visible = false;
    for (const listener of followed.listeners) listener();
    await vi.waitFor(() => expect(followed.calls.at(-1)).toBe(`open:beta:${JSON.stringify(files)}`));

    const count = followed.calls.length;
    for (const listener of followed.listeners) listener();
    followed.links.touch();
    await settle();
    await settle();
    expect(followed.calls).toHaveLength(count);
  });
});

describe("workspace shell core", () => {
  it("clamps and stores splits", () => {
    expect(withSplit({ code: 50, files: 224, guide: 46 }, "code", 99, 400)).toEqual({ code: 75, files: 224, guide: 46 });
    expect(withSplit({ code: 50, files: 224, guide: 46 }, "files", 400, 300).files).toBe(300);
    expect(readSplits("splits", "guide-top")).toEqual({ code: 54, files: 224, guide: 46 });
    const localStorage = memoryStorage({ splits: JSON.stringify({ code: 10, files: "wide", guide: 30 }) });
    vi.stubGlobal("window", { localStorage });
    expect(readSplits("splits", "side")).toEqual({ code: 25, files: 224, guide: 30 });
    expect(readSplits(false, "side")).toEqual({ code: 50, files: 224, guide: 46 });
    writeSplits("splits", { code: 60, files: 200, guide: 40 });
    expect(localStorage.items.get("splits")).toBe("{\"code\":60,\"files\":200,\"guide\":40}");
  });

  it("gives the separator its range and keys", () => {
    expect([filesLimit(1000), filesLimit(300), filesLimit(100)]).toEqual([420, 179, 49]);
    expect(separatorRange("files", 80)).toEqual({ max: 80, min: 80, step: 16 });
    const range = separatorRange("code");
    expect(["ArrowLeft", "ArrowRight", "Home", "End", "a"].map(key => separatorKey(key, "vertical", 50, range))).toEqual([45, 55, 25, 75, undefined]);
    expect(["ArrowUp", "ArrowDown", "ArrowLeft"].map(key => separatorKey(key, "horizontal", 50, range))).toEqual([45, 55, undefined]);
  });

  it("builds the tab bar for a wide and a narrow shell", () => {
    const items = [{ label: "Preview", value: "preview" }, { badge: "", label: "Terminal", value: "terminal" }];
    expect(activeTab("terminal", ["preview", "terminal"])).toBe("terminal");
    expect(activeTab("gone", ["preview", "terminal"])).toBe("preview");
    const wide = shellTabEntries({ compact: false, files: true, guided: true, items });
    expect(wide.map(entry => entry.value)).toEqual(["preview", "terminal"]);
    expect(wide[1]?.badge).toBeUndefined();
    const narrow = shellTabEntries({ compact: true, files: true, guided: false, items });
    expect(narrow.map(entry => entry.value)).toEqual(["pane:files", "pane:code", "tab:preview", "tab:terminal"]);
    expect(selectedTabEntry(narrow, true, "code", "preview")?.value).toBe("pane:code");
    expect(selectedTabEntry(narrow, true, "output", "terminal")?.value).toBe("tab:terminal");
  });
});

describe("workspace connect core", () => {
  it("keeps tokens in memory without a browser, and tells the host", () => {
    const seen: object[] = [];
    const store = createConnectStore({}, credentials => seen.push(credentials));
    store.load();
    store.set("github", "one");
    store.remove("github");
    expect(seen).toEqual([{}, { github: "one" }, {}]);
    expect(store.credentials()).toEqual({});
  });

  it("reads the stored tokens, writes each change, and survives a blocked storage", () => {
    const sessionStorage = memoryStorage({ "vitehub:connect": JSON.stringify({ github: "stored", vercel: 4 }) });
    vi.stubGlobal("window", { sessionStorage });
    const store = createConnectStore({}, () => {});
    expect(store.credentials()).toEqual({});
    store.load();
    expect(store.credentials()).toEqual({ github: "stored" });
    store.set("vercel", "two");
    expect(sessionStorage.items.get("vitehub:connect")).toBe("{\"github\":\"stored\",\"vercel\":\"two\"}");
    store.clear();
    expect(sessionStorage.items.has("vitehub:connect")).toBe(false);

    vi.stubGlobal("window", { localStorage: { getItem: () => "{", setItem: () => { throw new Error("full"); } } });
    const blocked = createConnectStore({ key: "k", storage: "local" }, () => {});
    blocked.load();
    blocked.set("github", "kept");
    expect(blocked.credentials()).toEqual({ github: "kept" });
  });

  it("labels the providers", () => {
    expect(connectProviderLabel("github")).toBe("GitHub");
    expect(defaultState({ auth: "token", env: "GITHUB_TOKEN", kind: "source", name: "github", reach: "browser" }).status).toBe("idle");
    expect(defaultState({ auth: "token", env: "CLOUDFLARE_API_TOKEN", kind: "deploy", name: "cloudflare", reach: "relay" }).status).toBe("needs-relay");
  });
});

describe("workspace render core", () => {
  function run(fn: Parameters<typeof createRenderRun>[0]["fn"]) {
    const states: RenderRunState[] = [];
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
    return { run: createRenderRun({ changed: state => states.push(state), example: alpha, files: { "a.ts": "a" }, fn, options: { document: html => `<body>${html}</body>` } }), states };
  }

  it("names the place of an issue, the state, and the tabs", () => {
    expect([{ message: "" }, { line: 3, message: "" }, { file: "a.ts", message: "" }, { file: "a.ts", line: 3, message: "" }].map(issueLocation)).toEqual([undefined, "Line 3", "a.ts", "a.ts:3"]);
    expect(renderRunState({ issues: [], running: true })).toEqual({ label: "Rendering", tone: "busy" });
    expect(renderRunState({ issues: [{ message: "x" }, { message: "y" }], running: false })).toEqual({ label: "2 issues", tone: "error" });
    expect(renderRunState({ issues: [], running: false })).toEqual({ label: "Rendered", tone: "ready" });
    expect(renderRunTabs(2)[1]?.badge).toBe(2);
    expect(renderRunTabs(0)[1]?.badge).toBeUndefined();
  });

  it("renders on connect, and again 200 ms after the last edit", async () => {
    vi.useFakeTimers();
    const fn = vi.fn(async (files: WorkspaceFiles) => ({ html: files["a.ts"] ?? "" }));
    const { run: render, states } = run(fn);
    expect(render.state().running).toBe(true);
    const stop = render.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(render.state()).toMatchObject({ issues: [], running: false });
    expect(render.state().html).toMatch(/^<body>a<script>.*scrollTo\(0,y\).*<\/script><\/body>$/);

    void render.setFiles({ "a.ts": "b" });
    await vi.advanceTimersByTimeAsync(150);
    void render.setFiles({ "c.ts": "c" });
    await vi.advanceTimersByTimeAsync(199);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenLastCalledWith({ "a.ts": "b", "c.ts": "c" }, { example: alpha });
    expect(render.state().html).toContain("<body>b<script>");
    expect(states.at(-1)).toBe(render.state());

    void render.setFiles({ "z.ts": "z" }, { mode: "replace" });
    expect(render.state().files).toEqual({ "z.ts": "z" });
    stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("turns a thrown error into an issue, and keeps the newer of two results", async () => {
    const failing = run(async () => { throw new Error("broken"); });
    await failing.run.open(alpha, { "a.ts": "a" });
    expect(failing.run.state()).toMatchObject({ html: undefined, issues: [{ message: "broken" }], running: false });

    const pending: ((html: string) => void)[] = [];
    const slow = run(() => new Promise(resolve => pending.push(html => resolve({ html, issues: [{ message: html }] }))));
    const first = slow.run.open(alpha, { "a.ts": "1" });
    const second = slow.run.open(beta, { "a.ts": "2" });
    pending[1]?.("new");
    pending[0]?.("old");
    await Promise.all([first, second]);
    expect(slow.run.state()).toMatchObject({ issues: [{ message: "new" }], running: false });
    expect(slow.run.state().html).toContain("<body>new<script>");
  });
});

describe("workspace web container core", () => {
  it("names the state of a run", () => {
    const run = { failure: undefined, previewUrl: undefined, status: "installing" };
    expect(webContainerRunState(run)).toEqual({ label: "Installing dependencies", tone: "busy" });
    expect(webContainerRunState({ ...run, status: "ready" })).toEqual({ label: "Starting", tone: "busy" });
    expect(webContainerRunState({ ...run, status: "constructor" })).toEqual({ label: "Starting", tone: "busy" });
    expect(webContainerRunState({ ...run, previewUrl: "http://x", status: "ready" })).toEqual({ label: "Running", tone: "ready" });
    expect(["install", "server", "boot"].map(kind => webContainerRunState({ ...run, failure: { kind } }).label)).toEqual(["Install failed", "The dev server stopped", "Did not start"]);
  });

  it("knows when the snapshot of an example still fits", () => {
    const booted: WorkspaceExample = { files: { "package.json": manifest() }, id: "a", label: "A" };
    expect(snapshotMatch({ "package.json": manifest() }, booted)).toEqual({ matches: true, sameManifest: true });
    expect(snapshotMatch({ "package.json": manifest({ name: "b", scripts: { dev: "vite --host" }, version: "2" }) }, booted)).toEqual({ matches: true, sameManifest: false });
    expect(snapshotMatch({ "package.json": manifest({ dependencies: { vite: "2" } }) }, booted)).toEqual({ matches: false, sameManifest: false });
    expect(snapshotMatch({ ".npmrc": "x", "package.json": manifest() }, booted)).toEqual({ matches: false, sameManifest: false });
    expect(snapshotMatch({ "package.json": "{" }, booted)).toEqual({ matches: false, sameManifest: false });
  });

  it("keeps the next example only when it needs no new boot", () => {
    const booted: WorkspaceExample = { files: { "package.json": manifest() }, id: "a", label: "A" };
    const next: WorkspaceExample = { files: { "package.json": manifest() }, id: "b", label: "B" };
    const snapshot = async () => new Uint8Array();
    const base = { booted, manifest: manifest(), next, nextSnapshot: () => snapshot, opened: booted, sameManifest: true, snapshot };
    expect(keepsExample(base)).toBe(true);
    expect(keepsExample({ ...base, nextSnapshot: () => undefined })).toBe(false);
    expect(keepsExample({ ...base, manifest: manifest({ name: "edited" }) })).toBe(false);
    expect(keepsExample({ ...base, next: { ...next, assets: {} } })).toBe(false);
    const plain = { ...base, nextSnapshot: () => undefined, snapshot: undefined };
    expect(keepsExample(plain)).toBe(true);
    expect(keepsExample({ ...plain, next: { ...next, files: { "package.json": manifest({ name: "other" }) } } })).toBe(false);
    const read = vi.fn(() => snapshot);
    expect(keepsExample({ ...base, nextSnapshot: read, sameManifest: false })).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("lists the tabs and the connected providers", () => {
    expect(connectedProviders([{ name: "github" }, { name: "vercel" }], { vercel: "t" })).toEqual(["vercel"]);
    expect(webContainerTabs(0, 0).map(tab => tab.value)).toEqual(["preview", "terminal"]);
    expect(webContainerTabs(2, 1)[2]).toEqual({ badge: 1, label: "Connect", value: "connect" });
    expect(webContainerTabs(2, 0)[2]?.badge).toBeUndefined();
  });

  it("lets one run boot at a time, and skips a run that left", async () => {
    const queue = createBootQueue();
    const log: string[] = [];
    let finish = () => {};
    const first = queue.take({ boot: () => new Promise<void>((resolve) => { log.push("boot:1"); finish = resolve; }), booted: () => false });
    const second = queue.take({ boot: async () => { log.push("boot:2"); }, booted: () => false });
    const third = queue.take({ boot: async () => { log.push("boot:3"); }, booted: () => true });
    void first.inTurn(async () => { log.push("action:1"); });
    void second.inTurn(async () => { log.push("action:2"); });
    const last = third.inTurn(async () => { log.push("action:3"); });
    await settle();
    expect(log).toEqual(["boot:1"]);
    first.leave();
    await settle();
    expect(log).toEqual(["boot:1"]);
    second.leave();
    finish();
    await last;
    expect(log).toEqual(["boot:1", "action:3"]);
  });
});

describe("workspace parts core", () => {
  it("builds the local command", () => {
    expect(canRunLocally({ "package.json": manifest() })).toBe(true);
    expect([canRunLocally({ "package.json": "{\"scripts\":{\"dev\":\" \"}}" }), canRunLocally({ "package.json": "{" }), canRunLocally(undefined)]).toEqual([false, false, false]);
    expect([localDirectory("My App!"), localDirectory("--")]).toEqual(["my-app", "vitehub-app"]);
    expect(localCommand("pnpm", "app", "url")).toBe("pnpm create vitehub@latest app --from url");
    expect(localCommand("npm", "app", "url")).toBe("npm create vitehub@latest app -- --from url");
    expect(localCommand("bun", "app", "url")).toBe("bun create vitehub app --from url");
    expect(readManager()).toBe("pnpm");
    vi.stubGlobal("localStorage", memoryStorage({ "vitehub:workspace:pm": "yarn" }));
    expect(readManager()).toBe("yarn");
    vi.stubGlobal("localStorage", memoryStorage({ "vitehub:workspace:pm": "cargo" }));
    expect(readManager()).toBe("pnpm");
  });

  it("names the language and the browser", () => {
    expect(["src/app.ts", "a/b.VUE", ".env", "Makefile", "x.constructor"].map(workspaceLanguage)).toEqual(["TypeScript", "Vue", "Plain Text", "Plain Text", "Plain Text"]);
    expect(detectUnsupportedBrowser("Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/17 Safari/605")).toBe("safari");
    expect(detectUnsupportedBrowser("Mozilla/5.0 (iPhone) AppleWebKit/605 CriOS/120 Chrome/120 Safari/604")).toBe("safari");
    expect(detectUnsupportedBrowser("Mozilla/5.0 (X11) AppleWebKit/537 Chrome/120 Safari/537")).toBe("unknown");
  });
});

describe("workspace preview core", () => {
  it("joins the preview address and reads the messages of the frame", () => {
    expect(join("https://x.test/", "/docs")).toBe("https://x.test/docs");
    expect(previewScript(true)).not.toBe(previewScript(false));
    expect(readLocation({ back: true, forward: 1, path: "/a", type: "location" })).toEqual({ back: true, forward: false, path: "/a" });
    expect([readLocation({ path: "/a", type: "other" }), readLocation({ path: 1, type: "location" }), readLocation("location")]).toEqual([undefined, undefined, undefined]);
  });

  it("knows a message from inside its frame", () => {
    const top = { parent: undefined as unknown };
    top.parent = top;
    const frame = { parent: top };
    const child = { parent: frame };
    const inside = (source: object, of: object | undefined) => Reflect.apply(isInside, undefined, [source, of]);
    expect([inside(frame, frame), inside(child, frame), inside(top, frame), inside(child, undefined)]).toEqual([true, true, false, false]);
  });
});
