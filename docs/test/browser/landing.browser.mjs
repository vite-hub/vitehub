import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { readZipFiles } from "@vite-hub/internal/playground";
import { chromium } from "playwright-core";
import { parse } from "yaml";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4870";

test("the homepage draws only the primitive icons in view", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1350, height: 940 }, reducedMotion: "reduce" });
  await page.goto(base);

  const tiles = page.locator("a.primitive-tile");
  const first = tiles.first();
  const last = tiles.last();
  await first.locator("canvas").waitFor();
  assert.equal(await last.locator("canvas").count(), 0);

  await last.scrollIntoViewIfNeeded();
  await page.waitForFunction((tile) => {
    const canvas = tile.querySelector("canvas");
    if (!canvas) return false;
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    return pixels.data.some(value => value > 0);
  }, await last.elementHandle());
  await first.locator("canvas").waitFor({ state: "detached" });

  await page.setViewportSize({ width: 412, height: 823 });
  await last.scrollIntoViewIfNeeded();
  await page.locator(".primitive-lines canvas").first().waitFor({ state: "detached" });
  assert.ok(await last.isVisible());
});

test("a headline comment drafts a change until the reader publishes it", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
  await page.goto(new URL("/cms", base).href);
  const demo = page.locator("#editor:not([inert])");
  const review = page.locator("#review");
  const title = demo.getByRole("textbox", { name: "Title" });
  const publish = demo.getByRole("button", { name: "Publish", exact: true });
  await demo.getByRole("button", { name: "Reset demo" }).click();
  await review.getByRole("button", { name: "Title: Pricing for small teams" }).click();
  const note = review.getByRole("textbox", { name: "Page comment" });
  assert.equal(await note.inputValue(), "Title: Pricing for small teams");
  assert.ok(await publish.isDisabled());
  await note.fill("Title: Simple pricing");
  await review.getByRole("button", { name: "Comment as Mia" }).click();
  await demo.getByText("Headline Agent", { exact: true }).waitFor();
  assert.ok(await publish.evaluate(button => button.getBoundingClientRect().top >= 0));
  assert.equal(await title.inputValue(), "Simple pricing");
  assert.equal(await review.locator("mark").innerText(), "Plans and pricing");
  await demo.getByRole("button", { name: "View published" }).click();
  const article = demo.locator("article");
  assert.equal(await article.locator("h2").innerText(), "Plans and pricing");
  await publish.click();
  assert.equal(await review.locator("mark").innerText(), "Simple pricing");
  assert.ok(await publish.isDisabled());

  for (const selector of ["p", "h2"]) {
    await article.locator(selector).first().evaluate(element => window.getSelection().selectAllChildren(element));
    await article.getByRole("button", { name: "Comment", exact: true }).click();
    await article.getByRole("textbox", { name: "Page comment" }).fill("Title: Fair pricing");
    await article.getByRole("button", { name: "Comment as Mia" }).click();
    assert.equal(await title.inputValue(), selector === "p" ? "Simple pricing" : "Fair pricing");
  }
  assert.equal(await review.locator("mark").innerText(), "Simple pricing");
});

test("the CMS demo keeps drafts and comments with their page", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto(new URL("/cms", base).href);
  const demo = page.locator("#editor:not([inert])");
  const title = demo.getByRole("textbox", { name: "Title" });
  const button = (name) => demo.getByRole("button", { name, exact: true });

  await button("pricing.md").waitFor();
  assert.equal(await page.getByRole("link", { name: "Register your components" }).getAttribute("href"), "/docs/cms/markdown-components");
  await page.getByText("Choose who writes drafts and who publishes.").waitFor();
  assert.equal(await demo.getByText("pricing.md", { exact: true }).filter({ visible: true }).count(), 1);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.locator("html.dark").waitFor();
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await page.locator("html.light").waitFor();
  const draftTitle = page.locator("#draft-title");
  await draftTitle.fill("A new heading");
  assert.equal(await title.inputValue(), "A new heading");
  assert.equal(await demo.locator("article h2").innerText(), "A new heading");
  const body = demo.getByRole("textbox", { name: "Page body" });
  const original = JSON.parse(await readFile(new URL("../../../templates/nuxt/cms/server/seed.json", import.meta.url), "utf8"));
  const text = (post) => post.split(/^---$/m)[2].trim();
  await body.getByRole("cell", { name: "$19/mo" }).waitFor();
  await button("Type / to add a block").click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Page body");
  assert.equal(await page.getByRole("listbox").count(), 0);
  await page.keyboard.type("/head");
  await page.getByRole("option", { name: "Heading 2" }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("New section");
  await demo.locator("article").getByRole("heading", { name: "New section", level: 2 }).waitFor();
  await demo.locator("article li").getByText("Team", { exact: true }).waitFor();
  await demo.getByRole("radio", { name: "Terns above the cliffs" }).check();
  const article = demo.locator("article");
  await button("View published").click();
  assert.equal(await article.locator("h2").first().innerText(), "Plans and pricing");
  await article.getByRole("img", { name: "A red sail in a breaking wave" }).waitFor();
  await article.getByRole("heading", { name: "New section" }).waitFor({ state: "detached" });
  await article.getByText("All paid plans include Slack, email, and webhook alerts.").evaluate((text) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await article.getByRole("button", { name: "Comment", exact: true }).click();
  await article.getByRole("textbox", { name: "Page comment" }).fill("Is SMS included?");
  await button("home.md").click();
  assert.equal(await article.getByRole("textbox", { name: "Page comment" }).count(), 0);
  await button("pricing.md").click();
  assert.equal(await article.getByRole("textbox", { name: "Page comment" }).inputValue(), "Is SMS included?");
  await article.getByRole("button", { name: "Comment as Mia" }).click();
  await demo.getByText("Is SMS included?").waitFor();
  assert.equal(await demo.locator("blockquote").innerText(), "All paid plans include Slack, email, and webhook alerts.");
  await button("View published").click();
  await button("View draft").click();
  await article.getByRole("heading", { name: "New section" }).waitFor();
  await article.getByRole("img", { name: "Terns above the cliffs" }).waitFor();
  const drafts = page.locator("#drafts");
  assert.equal(await drafts.locator("del").innerText(), "Plans and pricing");
  const height = await drafts.evaluate(section => section.offsetHeight);
  const titleTop = await draftTitle.evaluate(field => field.getBoundingClientRect().top + scrollY);
  await drafts.getByRole("tab", { name: "Published" }).click();
  assert.equal(await drafts.evaluate(section => section.offsetHeight), height);
  assert.equal(await drafts.getByRole("heading", { level: 3 }).evaluate(field => field.getBoundingClientRect().top + scrollY), titleTop);
  assert.equal(await drafts.getByRole("heading", { level: 3 }).innerText(), "Plans and pricing");
  await drafts.getByRole("img", { name: "A red sail in a breaking wave" }).waitFor();
  await drafts.getByRole("tab", { name: "Draft" }).click();
  assert.equal(await draftTitle.inputValue(), "A new heading");
  await drafts.getByRole("img", { name: "Terns above the cliffs" }).waitFor();
  const review = page.locator("#review");
  assert.equal(await review.locator("mark").innerText(), "Plans and pricing");
  await review.getByRole("button", { name: "New comment" }).click();
  const comment = review.getByRole("textbox", { name: "Page comment" });
  assert.ok(await comment.evaluate((field) => document.activeElement === field));
  await comment.fill("Could we change this heading?");
  await button("changelog.md").click();
  assert.equal(await comment.inputValue(), "");
  await button("pricing.md").click();
  assert.equal(await comment.inputValue(), "Could we change this heading?");
  await review.getByRole("button", { name: "Comment as Mia" }).click();
  await demo.getByText("Could we change this heading?").waitFor();
  await button("Resolve").first().click();
  await article.getByRole("button", { name: "Home" }).click();
  assert.equal(await button("home.md").getAttribute("aria-pressed"), "true");
  assert.equal(await title.inputValue(), "Know when your site goes down");
  await button("changelog.md").click();
  assert.equal(await article.getByRole("button", { name: "Changelog" }).getAttribute("aria-current"), "page");
  assert.equal(await title.inputValue(), "Changelog");
  assert.equal(await button("Reopen").count(), 0);
  await title.fill("Release notes");
  await button("Publish").click();
  await button("pricing.md").click();
  assert.equal(await title.inputValue(), "A new heading");
  await body.getByRole("heading", { name: "New section", level: 2 }).waitFor();
  assert.ok(await button("Reopen").isVisible());
  await button("Publish").click();
  assert.equal(await review.locator("mark").innerText(), "A new heading");
  const agent = page.locator("#agent");
  const nextSection = page.locator("#built-on");
  await nextSection.locator('a[href="/docs/forms"]').waitFor();
  await nextSection.getByRole("link", { name: "Comark" }).waitFor();
  const top = await nextSection.evaluate(section => section.offsetTop);
  for (const label of ["Claude", "MCP", "ChatGPT"]) {
    await agent.getByRole("tab", { name: label }).click();
    assert.equal(await nextSection.evaluate(section => section.offsetTop), top);
    const panel = agent.locator(".agent-view:visible");
    assert.equal(await panel.count(), 1);
    await panel.getByText(label === "MCP" ? "ViteHub MCP" : label, { exact: true }).waitFor();
    assert.match(await panel.innerText(), label === "MCP" ? /run_operation/ : label === "Claude" ? /Suggestion/ : /ViteHub CMS/);
  }
  await agent.getByRole("link", { name: "Apply to draft" }).click();
  assert.equal(await button("changelog.md").getAttribute("aria-pressed"), "true");
  await body.getByText(/December 18, 2026: Added scheduled maintenance windows/).waitFor();
  await demo.locator("article").getByText("DECEMBER 18, 2026", { exact: false }).first().waitFor();
  assert.ok(await button("Publish").isEnabled());
  await title.fill("Another draft");
  await button("View published").click();
  assert.equal(await article.locator("h2").first().innerText(), "Release notes");
  await article.getByText("Added scheduled maintenance windows.").waitFor({ state: "detached" });
  const downloadButton = page.getByRole("button", { name: "Download cms.zip" });
  const local = page.locator("#local");
  assert.equal(await local.locator("video").count(), 1);
  if (await page.getByRole("link", { name: "See the CLI" }).count()) {
    assert.equal(await downloadButton.count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /--from cms.zip|npx create-vitehub@/);
  } else {
    const setup = await local.innerText();
    assert.match(setup, /--from cms.zip/);
    if (setup.includes("Local checkout preview")) {
      assert.match(setup, /node packages\/create-vitehub\/src\/index.ts/);
      assert.doesNotMatch(setup, /pnpm install/);
    } else {
      assert.match(await page.locator("body").innerText(), /--template cms/);
      assert.match(setup, /cd site\s+pnpm install\s+pnpm dev/);
    }
    assert.equal(await downloadButton.count(), 1);
    const pending = page.waitForEvent("download");
    await downloadButton.click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), "cms.zip");
    const files = await readZipFiles(await readFile(await download.path()));
    const seed = new TextDecoder().decode(files["cms/server/seed.json"]);
    assert.doesNotMatch(seed, /Another draft|Is SMS included|Could we change this heading|scheduled maintenance windows/);
    const pages = JSON.parse(seed);
    for (const path of ["settings.json", "home.md"]) assert.equal(pages[path], original[path]);
    const changelog = pages["pages/changelog.md"];
    assert.equal(parse(changelog.split(/^---$/m)[1]).title, "Release notes");
    assert.equal(text(changelog), text(original["pages/changelog.md"]));
    const pricing = pages["pages/pricing.md"];
    assert.ok(text(pricing).startsWith(text(original["pages/pricing.md"]).split("\n\n")[0]));
    assert.match(pricing, /::pricing\{featured="Team"\}/);
    assert.equal(parse(pricing.split(/^---$/m)[1]).title, "A new heading");
    assert.match(pricing, /## New section/);
    assert.match(pricing, /\/images\/cms\/terns.webp/);
    assert.ok(files["cms/public/images/cms/terns.webp"].length);
  }

  await button("Reset demo").click();
  assert.equal(await title.inputValue(), "Plans and pricing");
  assert.equal(await review.locator("mark").innerText(), "Plans and pricing");
  assert.ok(await button("Publish").isDisabled());

  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(await page.locator("header").getByRole("link", { name: "Docs", exact: true }).isVisible());
  assert.ok(await demo.getByText(/stay in this tab/).isVisible());
});

test("the CMS walkthrough steps through each chapter with reduced motion and can replay on demand", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 720 } });
  await page.goto(new URL("/cms#local", base).href);
  await page.locator("#editor:not([inert])").waitFor();
  const local = page.locator("#local");
  const walkthrough = local.locator("figure");
  const chapter = (name) => walkthrough.getByRole("button", { name, exact: true });
  assert.equal(await walkthrough.getByRole("button", { name: /walkthrough animation/ }).count(), 0);
  assert.equal(await walkthrough.getByRole("heading", { level: 3 }).innerText(), "Pricing for small teams");
  assert.equal(await chapter("Publish").getAttribute("aria-current"), "step");

  await chapter("Create").click();
  await walkthrough.getByText("Local: http://localhost:3000/").waitFor();
  assert.match(await walkthrough.innerText(), /--template cms --yes/);
  await chapter("Draft").click();
  await walkthrough.getByText(/Headline Agent saved “Pricing for small teams” as a draft/).waitFor();
  await chapter("Review").click();
  await walkthrough.getByText("Changed by the Headline Agent").waitFor();
  assert.ok(await walkthrough.evaluate(element => element.scrollWidth <= element.clientWidth));

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await walkthrough.evaluate(element => element.scrollIntoView({ block: "center" }));
  const control = (action) => walkthrough.getByRole("button", { name: `${action} walkthrough animation` });
  await chapter("Create").click();
  await control("Pause").click();
  await walkthrough.getByText(/^Terminal( preview)?$/).waitFor();
  await control("Resume").click();
  await chapter("Publish").click();
  await control("Replay").click({ timeout: 10_000 });
  await control("Pause").click();
  assert.equal(await chapter("Create").getAttribute("aria-current"), "step");

  const video = local.locator("video");
  assert.ok(await video.isHidden());
  await local.locator("summary").click();
  assert.ok(await video.isVisible());
  assert.equal(await video.locator("track[kind=captions]").count(), 1);
});

test("the CMS preview highlights only the new words until publication", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } });
  await page.clock.install();
  await page.goto(new URL("/cms", base).href);
  const demo = page.locator("#editor:not([inert])");
  await demo.locator(".ProseMirror").waitFor();
  await demo.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const mark = demo.locator("article mark");
  const height = await demo.evaluate(el => el.offsetHeight);
  await page.clock.runFor(10_500);
  assert.match(await mark.innerText(), /^Annual bill/);
  assert.equal(await demo.evaluate(el => el.offsetHeight), height);
  await page.clock.runFor(6_000);
  await demo.getByRole("button", { name: "Replay" }).waitFor();
  assert.equal(await mark.count(), 0);
  assert.match(await demo.locator("article").innerText(), /Paid plans bill monthly\. Annual billing saves two months\./);
  assert.equal(await demo.evaluate(el => el.offsetHeight), height);
});

test("only a plain link in prose takes the kit underline", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL("/docs/kv", base).href);
  const line = selector => page.locator(selector).first().evaluate(link => getComputedStyle(link).textDecorationLine);
  assert.equal(await line(".docs-content p > a:not([class])"), "underline");
  assert.equal(await line(".docs-content a[data-slot='button']"), "none");
  assert.equal(await line("a.vh-docs-sidebar-link"), "none");
});
