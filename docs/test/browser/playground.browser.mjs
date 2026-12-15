import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4871";
const shots = process.env.PLAYGROUND_SCREENSHOTS;
const playground = `${base}/playground`;
const bootTimeout = 10 * 60_000;

async function shot(page, name) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

function containerFrames(page) {
  return page.frames().filter(frame => frame.url().includes("stackblitz") || frame.url().includes("webcontainer-api.io"));
}

async function readPreview(page, pattern) {
  let text = "";
  for (let attempt = 0; attempt < 120 && !pattern.test(text); attempt++) {
    await page.waitForTimeout(500);
    text = "";
    for (const frame of page.frames().filter(candidate => candidate.url().includes("webcontainer-api.io"))) {
      const read = frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      text += await Promise.race([read, new Promise(done => setTimeout(done, 1000, ""))]);
    }
  }
  return text.trim();
}

async function readPreviewTab(page, pattern) {
  let text = "";
  for (let attempt = 0; attempt < 10 && !pattern.test(text); attempt++) {
    const popup = page.context().waitForEvent("page");
    await page.getByRole("link", { name: "Open preview in a new tab" }).click();
    const tab = await popup;
    text = await tab.locator("body").innerText({ timeout: 30_000 }).catch(() => "");
    await tab.close();
    if (!pattern.test(text)) await page.waitForTimeout(2000);
  }
  return text.trim();
}

async function chatInPreview(page, title, text) {
  let chat;
  for (let attempt = 0; attempt < 120 && !chat; attempt++) {
    await page.waitForTimeout(500);
    for (const frame of page.frames().filter(candidate => candidate.url().includes("webcontainer-api.io"))) {
      const read = frame.evaluate(() => document.getElementById("input") ? document.title : "").catch(() => "");
      if (title.test(await Promise.race([read, new Promise(done => setTimeout(done, 1000, ""))]))) chat = frame;
    }
  }
  assert.ok(chat, `the preview shows a page titled ${title}`);
  await chat.locator("#input").fill(text);
  await chat.locator("#input").press("Enter");
  await chat.getByText(`You said "${text}". This reply came from the support Agent.`).waitFor({ timeout: 60_000 });
}

async function waitForApp(page) {
  await page.locator(".vh-ws-preview-frame").waitFor({ timeout: bootTimeout });
  await page.locator(".vh-ws-boot").waitFor({ state: "detached", timeout: bootTimeout });
}

async function replaceWord(page, from, to) {
  const point = await page.evaluate((word) => {
    const walker = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent.indexOf(word);
      if (index === -1) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
  }, from);
  assert.ok(point, `the editor shows ${from}`);
  await page.mouse.dblclick(point.x, point.y);
  await page.keyboard.type(to);
}

test("phone template pages show setup requirements once without linking to themselves", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const template of ["agent", "dashboard"]) {
    const path = `/templates/${template}`;
    await page.goto(base + path);
    const main = page.locator(".vh-workspace-gate-content");
    await main.getByRole("button", { name: "Download files" }).waitFor();
    assert.equal(await main.locator(`a[href="${path}"]`).count(), 0);
    assert.equal((await main.innerText()).match(/GiB/g)?.length, 1);
    assert.ok(await main.getByRole("link", { name: "Playground", exact: true }).isVisible());
  }
});

test("runs the playground in the browser", { timeout: 30 * 60_000 }, async (t) => {
  const browser = await chromium.launch({ args: ["--headless=new"] });
  t.after(() => browser.close());
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await desktop.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  let shareLink = "";

  await t.test("desktop: boots a template, edits it, shares it, and downloads it", async (step) => {
    const page = await desktop.newPage();
    step.after(() => page.close().catch(() => {}));
    page.on("pageerror", error => console.log("[page error]", error.message));
    const started = performance.now();
    const response = await page.goto(playground);
    assert.equal(response?.headers()["cross-origin-embedder-policy"], "credentialless");
    assert.equal(response?.headers()["cross-origin-opener-policy"], "same-origin");
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    await page.locator(".vh-ws-shell").waitFor();
    await page.getByRole("treeitem", { name: "settings.post.ts" }).waitFor();
    const files = page.locator(".vh-ws-pane--files");
    await files.getByRole("link", { name: /on GitHub/ }).waitFor();
    assert.equal(await page.locator(".vh-docs-aside .vh-docs-aside-footer").count(), 0);
    assert.equal(await page.locator(".vh-docs-credit").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Reset", exact: true }).innerText(), "");
    await shot(page, "desktop-booting");

    await waitForApp(page);
    assert.match(await readPreview(page, /"ok"/), /"ok":\s*true/);
    console.log(`first boot: preview ready ${((performance.now() - started) / 1000).toFixed(1)} s after page load`);
    await shot(page, "desktop-ready");

    await page.getByRole("treeitem", { name: "health.get.ts" }).click();
    await replaceWord(page, "true", "\"edited\"");
    await page.waitForTimeout(3000);
    assert.match(await readPreviewTab(page, /edited/), /"ok":\s*"edited"/);
    await page.getByRole("button", { name: "Reload preview" }).click();
    await shot(page, "desktop-edited");

    const more = page.getByRole("button", { name: "More actions" });
    await more.click();
    await page.getByRole("menuitem", { name: "Run locally" }).waitFor();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await page.getByText("Link copied", { exact: true }).waitFor();
    shareLink = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(shareLink, /\/playground#code=[\w-]+$/);
    console.log(`share link: ${shareLink.length} characters`);

    const download = page.waitForEvent("download");
    await more.click();
    await page.getByRole("menuitem", { name: "Download" }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), "vitehub-kv.zip");
    const dir = await mkdtemp(join(tmpdir(), "vitehub-playground-"));
    try {
      await file.saveAs(join(dir, "app.zip"));
      execFileSync("unzip", ["-q", "app.zip"], { cwd: dir });
      assert.match(execFileSync("cat", ["vitehub-kv/server/api/health.get.ts"], { cwd: dir, encoding: "utf8" }), /ok: "edited"/);
      assert.match(execFileSync("cat", ["vitehub-kv/vite.config.ts"], { cwd: dir, encoding: "utf8" }), /kv:/);
    }
    finally {
      await rm(dir, { recursive: true, force: true });
    }

    await page.getByRole("button", { name: /^Example:/ }).click();
    await page.getByRole("menuitemcheckbox", { name: /^Agent/ }).waitFor();
    await page.waitForTimeout(500);
    await shot(page, "desktop-templates");
    await page.getByRole("menuitemcheckbox", { name: /^Agent/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Replace files" }).click();
    await page.getByRole("treeitem", { name: "greeting.ts" }).waitFor();
    await page.waitForURL(/\/playground\?example=agent$/);
    await waitForApp(page);
    assert.match(await readPreview(page, /"ok"/), /"ok":\s*true/);
    await shot(page, "desktop-agent");

    await page.getByRole("button", { name: /^Example:/ }).click();
    await page.getByRole("menuitemcheckbox", { name: /^Channels/ }).click();
    await page.getByRole("treeitem", { name: "support.ts" }).waitFor();
    await page.waitForURL(/\/playground\?example=channels$/);
    await waitForApp(page);
    await chatInPreview(page, /Slack simulator/, "Hello from Slack");
    await shot(page, "desktop-channels");
    await page.getByLabel("Preview path").fill("/_vitehub/agents/support/webhooks/discord");
    await page.getByLabel("Preview path").press("Enter");
    await chatInPreview(page, /Discord simulator/, "Hello from Discord");

    await page.getByRole("button", { name: /^Example:/ }).click();
    await page.getByRole("menuitemcheckbox", { name: /^KV/ }).click();
    await page.getByRole("treeitem", { name: "settings.post.ts" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.close();
  });

  await t.test("desktop: a share link restores the files in a new page", async (step) => {
    const page = await desktop.newPage();
    step.after(() => page.close().catch(() => {}));
    await page.goto(shareLink);
    await page.getByRole("treeitem", { name: "health.get.ts" }).click();
    await page.locator(".cm-content").filter({ hasText: "ok: \"edited\"" }).waitFor();
    await waitForApp(page);
    assert.match(await readPreview(page, /edited/), /"ok":\s*"edited"/);
    assert.equal(await page.locator(".vh-workspace-notice").count(), 0);
    await shot(page, "desktop-share-restored");

    await page.goto(`${playground}#code=broken`);
    await page.getByText("This link has no files that the playground can read.").waitFor();
    await page.close();
  });

  await t.test("tablet: boots only after a tap", async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 1180 } });
    await page.goto(playground);
    await page.getByRole("button", { name: "Open playground" }).waitFor();
    await page.waitForTimeout(3000);
    assert.equal(containerFrames(page).length, 0, "no WebContainer before the tap");
    await page.getByRole("button", { name: "Open playground" }).click();
    await page.locator(".vh-ws-shell").waitFor();
    await page.close();
  });

  await t.test("phone: a card, never a WebContainer", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
    await page.goto(playground);
    await page.getByText("The live playground runs in a desktop browser.").waitFor();
    await page.waitForTimeout(3000);
    assert.equal(containerFrames(page).length, 0);
    assert.equal(await page.locator(".vh-ws-shell").count(), 0);
    await shot(page, "mobile");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download files" }).click();
    assert.equal((await download).suggestedFilename(), "vitehub-kv.zip");
    const current = page.locator('.vh-docs-playground-list [aria-current="true"]');
    assert.equal(await current.innerText(), "KV");
    await page.getByRole("link", { name: "Queue", exact: true }).click();
    await page.locator('.vh-workspace-gate[data-state="phone"]').waitFor();
    assert.equal(await current.innerText(), "Queue");
    assert.ok(await page.getByText("Queue example", { exact: true }).isVisible());
    const queue = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download files" }).click();
    assert.equal((await queue).suggestedFilename(), "vitehub-queue.zip");
    await page.close();
  });

  await t.test("unsupported browser: an inline notice and no workspace", async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
    });
    const page = await context.newPage();
    await page.route(`${playground}*`, async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers() };
      delete headers["cross-origin-embedder-policy"];
      delete headers["cross-origin-opener-policy"];
      await route.fulfill({ response, headers });
    });
    await page.goto(playground);
    await page.getByText("The live workspace does not run in Safari").waitFor();
    await page.getByRole("button", { name: "Download files" }).waitFor();
    assert.equal(await page.locator(".vh-ws-shell").count(), 0);
    await shot(page, "safari");
    await context.close();
  });

  await t.test("the docs get no isolation headers, and links across the boundary load a new document", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const docs = await page.goto(`${base}/docs`);
    assert.equal(docs?.headers()["cross-origin-embedder-policy"], undefined);
    assert.equal(docs?.headers()["cross-origin-opener-policy"], undefined);
    const home = await page.goto(base);
    assert.equal(home?.headers()["cross-origin-opener-policy"], undefined);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Playground" }).click();
    await page.waitForURL(/\/playground$/);
    await page.locator(".vh-ws-shell").waitFor();
    assert.equal(await page.evaluate(() => crossOriginIsolated), true, "the playground loaded as a new isolated document");
    await page.getByRole("navigation", { name: "ViteHub navigation" }).getByRole("link", { name: "Get started" }).click();
    await page.waitForURL(/\/docs\/getting-started$/);
    assert.equal(await page.evaluate(() => crossOriginIsolated), false, "the docs page loaded as a new document");
    await page.close();
  });
});

async function addressIs(page, path) {
  let value = "";
  for (let attempt = 0; attempt < 40 && value !== path; attempt++) {
    value = await page.getByLabel("Preview path").inputValue();
    if (value !== path) await page.waitForTimeout(250);
  }
  assert.equal(value, path);
}

async function uiFrame(page, selector = "[data-slot='tabs']") {
  for (let attempt = 0; attempt < 240; attempt++) {
    for (const frame of page.frames().filter(candidate => candidate.url().includes("webcontainer-api.io"))) {
      const found = frame.evaluate(selector => !!document.querySelector(selector), selector).catch(() => false);
      if (await Promise.race([found, new Promise(done => setTimeout(done, 1000, false))])) return frame;
    }
    await page.waitForTimeout(500);
  }
  assert.fail(`the preview shows ${selector}`);
}

test("syncs Notes before Vite starts and keeps the note after a source edit", { timeout: 15 * 60_000 }, async (t) => {
  const browser = await chromium.launch({ args: ["--headless=new"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const editors = "[data-editor] .ProseMirror[contenteditable=true]";
  const started = performance.now();
  await page.goto(`${playground}?example=notes`, { waitUntil: "domcontentloaded" });
  const local = page.locator(editors);
  await local.nth(1).filter({ hasText: "Friday in Lisbon" }).waitFor();
  await local.first().getByText("Friday in Lisbon").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" at noon");
  await local.nth(1).filter({ hasText: "Friday in Lisbon at noon" }).waitFor();
  console.log(`Notes synced an edit in ${((performance.now() - started) / 1000).toFixed(2)} s`);
  await page.locator("[data-editor=Leo] .collaboration-carets__label", { hasText: "Maya" }).waitFor();
  await page.getByLabel("Leo page title").fill("Weekend plans");
  await page.getByLabel("Leo page title").press("Enter");
  assert.equal(await page.getByLabel("Maya page title").inputValue(), "Weekend plans");
  await shot(page, "notes-local");

  await replaceWord(page, "Maya", "Ava");
  await waitForApp(page);
  const app = await uiFrame(page, editors);
  await app.locator("[data-editor=Ava]").waitFor();
  const live = app.locator(editors);
  await live.nth(1).getByText("Friday in Lisbon at noon").click();
  await page.keyboard.press("End");
  assert.equal(await app.getByLabel("Ava page title").inputValue(), "Weekend plans");
  await page.keyboard.insertText(" sharp");
  await live.first().filter({ hasText: "Friday in Lisbon at noon sharp" }).waitFor();
  await shot(page, "notes-live");
});

test("runs the ViteHub UI template in a browser frame", { timeout: 15 * 60_000 }, async (t) => {
  const browser = await chromium.launch({ args: ["--headless=new"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", error => console.log("[page error]", error.message));
  const started = performance.now();
  await page.goto(`${playground}?example=ui`);
  await page.getByRole("treeitem", { name: "App.vue" }).waitFor();
  await page.getByRole("button", { name: "Example: ViteHub UI" }).waitFor();
  await waitForApp(page);
  let app = await uiFrame(page);
  await app.getByRole("heading", { name: "Launch plan" }).waitFor();
  console.log(`ViteHub UI: preview ready ${((performance.now() - started) / 1000).toFixed(1)} s after page load`);
  await shot(page, "ui-ready");

  await app.getByRole("button", { name: "Invite a member" }).click();
  await app.getByRole("dialog", { name: "Invite a member" }).waitFor();
  await app.getByLabel("Name").fill("Linus Torvalds");
  await page.waitForTimeout(400);
  await shot(page, "ui-dialog");
  await app.getByRole("button", { name: "Invite", exact: true }).click();
  await app.locator("[data-slot=toast-title]", { hasText: "Invitation sent" }).waitFor();
  await app.getByRole("dialog").waitFor({ state: "detached" });
  await app.getByRole("tab", { name: "Members" }).click();
  await app.getByRole("tabpanel").getByText("Linus Torvalds", { exact: true }).waitFor();
  assert.equal(await app.getByRole("tab", { name: "Members" }).getAttribute("aria-selected"), "true");
  await app.getByRole("button", { name: "Actions" }).click();
  await app.getByRole("menuitem", { name: "Duplicate" }).click();
  await app.locator("[data-slot=toast-title]", { hasText: "Duplicated the project" }).waitFor();
  await app.getByRole("button", { name: "Copy the project link" }).hover();
  await app.getByRole("tooltip").waitFor();
  await shot(page, "ui-parts");

  await app.evaluate(() => { window.vitehubMark = true; });
  await replaceWord(page, "Ada", "Ida");
  await page.getByText("hmr update /src/App.vue").waitFor({ state: "attached", timeout: 60_000 });
  await app.getByRole("tab", { name: "Members" }).click();
  await app.getByRole("tabpanel").getByText("Ida Lovelace", { exact: true }).waitFor();
  await shot(page, "ui-edited");
  assert.equal(await app.evaluate(() => window.vitehubMark), true, "the edit did not reload the page");

  await app.evaluate(() => history.pushState({}, "", "/members?from=test"));
  await addressIs(page, "/members?from=test");
  assert.match(await page.getByRole("link", { name: "Open preview in a new tab" }).getAttribute("href"), /\/members\?from=test$/);
  await page.getByRole("button", { name: "Go back" }).click();
  await addressIs(page, "/");
  assert.equal(await app.evaluate(() => location.pathname), "/");
  await page.getByRole("button", { name: "Go forward" }).click();
  await addressIs(page, "/members?from=test");

  await page.getByRole("button", { name: "Phone", exact: true }).click();
  await page.waitForTimeout(400);
  app = await uiFrame(page);
  assert.equal(await app.evaluate(() => innerWidth), 390);
  await shot(page, "ui-phone");
  await page.getByRole("button", { name: "Tablet", exact: true }).click();
  await page.waitForTimeout(400);
  assert.equal(await app.evaluate(() => innerWidth), 768);
  await shot(page, "ui-tablet");
  await page.getByRole("button", { name: "Desktop", exact: true }).click();
  await page.waitForTimeout(400);
  assert.ok(await app.evaluate(() => innerWidth) > 390);
  assert.equal(await app.evaluate(() => window.vitehubMark), true, "the width switch kept the same page");

  await page.getByRole("button", { name: /^Example:/ }).click();
  await page.getByRole("menuitemcheckbox", { name: /^ViteHub UI/ }).waitFor();
  await page.waitForTimeout(500);
  await shot(page, "ui-templates");
  await page.keyboard.press("Escape");
  await page.close();
});
