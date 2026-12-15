import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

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

test("the CMS demo keeps drafts and comments with their page", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(new URL("/cms", base).href);
  const demo = page.locator("#editor:not([inert])");
  const title = demo.getByRole("textbox", { name: "Title" });
  const button = (name) => demo.getByRole("button", { name, exact: true });

  const draftTitle = page.locator("#draft-title");
  await draftTitle.fill("A new heading");
  assert.equal(await title.inputValue(), "A new heading");
  assert.equal(await demo.locator("article h2").innerText(), "A new heading");
  const body = demo.getByRole("textbox", { name: "Page body" });
  await button("Type / to insert a block").click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Page body");
  assert.equal(await page.getByRole("listbox").count(), 0);
  await page.keyboard.type("/head");
  await page.getByRole("option", { name: "Heading 2" }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("New section");
  await demo.locator("article").getByRole("heading", { name: "New section", level: 2 }).waitFor();
  await demo.getByRole("radio", { name: "Terns above the cliffs" }).check();
  const article = demo.locator("article");
  await button("View published").click();
  assert.equal(await article.locator("h2").first().innerText(), "Log every mile at sea");
  await article.getByRole("img", { name: "A red sail in a breaking wave" }).waitFor();
  await article.getByRole("heading", { name: "New section" }).waitFor({ state: "detached" });
  await article.getByText("wherever you sail").evaluate((text) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await article.getByRole("button", { name: "Comment", exact: true }).click();
  await article.getByRole("textbox", { name: "Page comment" }).fill("Does this work offline?");
  await button("pricing.md").click();
  assert.equal(await article.getByRole("textbox", { name: "Page comment" }).count(), 0);
  await button("home.md").click();
  assert.equal(await article.getByRole("textbox", { name: "Page comment" }).inputValue(), "Does this work offline?");
  await article.getByRole("button", { name: "Comment as Mia" }).click();
  await demo.getByText("Does this work offline?").waitFor();
  assert.equal(await demo.locator("blockquote").innerText(), "wherever you sail");
  await button("View published").click();
  await button("View draft").click();
  await article.getByRole("heading", { name: "New section" }).waitFor();
  await article.getByRole("img", { name: "Terns above the cliffs" }).waitFor();
  const drafts = page.locator("#drafts");
  assert.equal(await drafts.locator("del").innerText(), "Log every mile at sea");
  const height = await drafts.evaluate(section => section.offsetHeight);
  const titleTop = await draftTitle.evaluate(field => field.getBoundingClientRect().top + scrollY);
  await drafts.getByRole("tab", { name: "Published" }).click();
  assert.equal(await drafts.evaluate(section => section.offsetHeight), height);
  assert.equal(await drafts.getByRole("heading", { level: 3 }).evaluate(field => field.getBoundingClientRect().top + scrollY), titleTop);
  assert.equal(await drafts.getByRole("heading", { level: 3 }).innerText(), "Log every mile at sea");
  await drafts.getByRole("img", { name: "A red sail in a breaking wave" }).waitFor();
  await drafts.getByRole("tab", { name: "Draft" }).click();
  assert.equal(await draftTitle.inputValue(), "A new heading");
  await drafts.getByRole("img", { name: "Terns above the cliffs" }).waitFor();
  const review = page.locator("#review");
  assert.equal(await review.locator("mark").innerText(), "Log every mile at sea");
  await review.getByRole("button", { name: "New comment" }).click();
  const comment = review.getByRole("textbox", { name: "Page comment" });
  assert.ok(await comment.evaluate((field) => document.activeElement === field));
  await comment.fill("Could we change this heading?");
  await button("product.md").click();
  assert.equal(await comment.inputValue(), "");
  await button("home.md").click();
  assert.equal(await comment.inputValue(), "Could we change this heading?");
  await review.getByRole("button", { name: "Comment as Mia" }).click();
  await demo.getByText("Could we change this heading?").waitFor();
  await button("Resolve").first().click();
  await article.getByRole("button", { name: "Pricing" }).click();
  assert.equal(await button("pricing.md").getAttribute("aria-pressed"), "true");
  assert.equal(await title.inputValue(), "Pay per boat, not crew");
  await button("product.md").click();
  assert.equal(await article.getByRole("button", { name: "Product" }).getAttribute("aria-current"), "page");
  assert.equal(await title.inputValue(), "Automatic passage logs");
  assert.equal(await button("Reopen").count(), 0);
  await button("home.md").click();
  assert.equal(await title.inputValue(), "A new heading");
  await body.getByRole("heading", { name: "New section", level: 2 }).waitFor();
  assert.ok(await button("Reopen").isVisible());
  await button("Publish").click();
  assert.equal(await review.locator("mark").innerText(), "A new heading");
  const agent = page.locator("#agent");
  const nextSection = page.locator("#built-on");
  const top = await nextSection.evaluate(section => section.offsetTop);
  for (const label of ["Claude", "MCP", "ChatGPT"]) {
    await agent.getByRole("tab", { name: label }).click();
    assert.equal(await nextSection.evaluate(section => section.offsetTop), top);
    await agent.getByText(label === "MCP" ? "ViteHub MCP" : label, { exact: true }).and(agent.locator("div")).waitFor();
  }
  await agent.getByRole("link", { name: "Apply to draft" }).click();
  await body.getByText(/GPS routes/).waitFor();
  await body.getByRole("heading", { name: "New section", level: 2 }).waitFor();
  assert.ok(await button("Publish").isEnabled());
  await title.fill("Another draft");
  await button("View published").click();
  assert.equal(await article.locator("h2").first().innerText(), "A new heading");
  await article.getByRole("heading", { name: "New section" }).waitFor();
  await article.getByRole("img", { name: "Terns above the cliffs" }).waitFor();
  await button("Reset demo").click();
  assert.equal(await title.inputValue(), "Log every mile at sea");
  assert.equal(await review.locator("mark").innerText(), "Log every mile at sea");
  assert.ok(await button("Publish").isDisabled());

  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(await page.locator("header").getByRole("link", { name: "Docs", exact: true }).isVisible());
  assert.ok(await demo.getByText(/stay in this tab/).isVisible());
});
