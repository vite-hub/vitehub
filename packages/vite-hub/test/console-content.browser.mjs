import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";

const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";
const output = process.env.CONSOLE_TEST_ARTIFACTS;
const body =
  "July and August bring warm days and afternoon rain.\n\n## Plan your day\n\nKeep a light raincoat in your bag.\n\n- Drink water\n- Take a break\n";
const contribution = {
  id: "content",
  label: "Content",
  description: "Edit Content documents.",
  icon: "i-lucide-file-pen-line",
  view: { kind: "document-editor", notice: "Synthetic local documents." },
};
const collections = ["en", "es", "th"].map((name, index) => ({
  name,
  label: ["English", "Español", "ไทย"][index],
  path: `content/${name}/**/*.md`,
  titleField: "title",
  access: { read: true, write: true, publish: true },
  schema: {
    type: "object",
    properties: { title: { type: "string", minLength: 1 }, description: { type: "string" } },
    required: ["title"],
  },
}));

async function fixture(page, collectionDefinitions = collections) {
  const controls = { delay: {}, hold: {}, fail: {}, reads: [], saves: [], publishes: [], renames: [], lists: [], usedIn: {} };
  const documents = Array.from({ length: 9 }, (_, index) => ({
    id: index ? `document-${index}` : "weather",
    collection: "en",
    path: `content/en/${index ? `document-${index}` : "weather"}.md`,
    data: {
      title: index ? `Document ${index}` : "July in Thailand",
      description: "Synthetic content for a local browser check.",
    },
    body,
    digest: `digest-${index}`,
    revision: "revision-1",
    state: "published",
    updatedAt: "2026-10-28T10:00:00.000Z",
  }));
  const states = () => ({
    draft: documents.filter((doc) => doc.state === "draft").length,
    changed: documents.filter((doc) => doc.state === "changed").length,
    published: documents.filter((doc) => doc.state === "published").length,
    deleted: 0,
  });
  await page.route("**/_vitehub/rpc", async (route) => {
    const { m: operation, a: [input = {}], i } = route.request().postDataJSON();
    const action = operation === "documents.action" ? input.action : operation;
    if (controls.hold[action]) await controls.hold[action];
    if (controls.delay[action])
      await new Promise((resolve) => setTimeout(resolve, controls.delay[action]));
    const failure = controls.fail[action];
    if (failure)
      return route.fulfill({
        status: failure.status ?? 503,
        json: {
          t: "s",
          i,
          e: failure === true ? {
            status: 503,
            code: "CONSOLE_REQUEST_FAILED",
            message: "The local fixture is temporarily unavailable.",
          } : failure,
        },
      });
    const query = input.body ?? {};
    let value;
    if (operation === "sections.list")
      value = {
        sections: ["content"],
        contributions: [contribution],
        projectName: "Content playground",
        scoped: true,
        auth: false,
      };
    else if (operation === "definitions.list")
      value = { section: "content", kind: "document-editor", collections: collectionDefinitions };
    else if (operation === "documents.action") {
      const document = documents.find((doc) => doc.collection === query.collection && doc.id === query.id);
      if (action === "overview")
        value = {
          collections: collections.map((collection) => ({
            name: collection.name,
            label: collection.label,
            states: states(),
            changes: [],
            total: 9,
          })),
          activity: [],
          totals: states(),
        };
      else if (action === "list") {
        controls.lists.push(query.sort);
        const offset = Number(query.cursor ?? 0);
        const end = offset + (query.limit ?? 20);
        const items = documents.filter(
          (doc) =>
            !doc.denied &&
            doc.collection === query.collection &&
            (!query.search || (doc.searchText ?? doc.data.title).toLowerCase().includes(query.search.toLowerCase())) &&
            (!query.state || doc.state === query.state),
        );
        if (query.sort) {
          const { field, direction } = query.sort;
          const valueOf = (doc) => field === "id" ? doc.id : String(doc.data[field] ?? "");
          items.sort((left, right) => valueOf(left).localeCompare(valueOf(right)) * (direction === "desc" ? -1 : 1));
        }
        value = {
          items: items.slice(offset, end).map((doc) => ({ ...doc, title: doc.data.title })),
          changes: documents
            .filter((doc) => doc.state !== "published")
            .map((doc) => ({ id: doc.id, digest: doc.digest, state: doc.state })),
          states: states(),
          total: items.length,
          nextCursor: end < items.length ? String(end) : null,
          scheduled: 0,
        };
      } else if (action === "get" && document?.denied) {
        return route.fulfill({ status: 403, json: { t: "s", i, e: { status: 403, message: "Read denied." } } });
      } else if (action === "get") {
        controls.reads.push(query);
        value = document && controls.usedIn[document.id] ? { ...document, usedIn: controls.usedIn[document.id] } : (document ?? null);
      } else if (action === "preview")
        value = { token: "preview", parameter: "vitehub-content-preview", expiresAt: new Date(Date.now() + 120_000).toISOString() };
      else if (action === "raw")
        value = document
          ? { ...document, text: `---\ntitle: ${document.data.title}\n---\n\n${document.body}` }
          : null;
      else if (action === "sessions")
        value = { available: false, sessions: [], user: { id: "local", name: "Local editor" } };
      else if (action === "session")
        value = {
          available: false,
          lease: false,
          digest: document?.digest ?? null,
          sessions: [],
          user: { id: "local", name: "Local editor" },
        };
      else if (action === "save") {
        assert.ok(document);
        controls.saves.push(query);
        Object.assign(document, {
          body: query.body,
          data: query.data,
          state: "changed",
          digest: `saved-${controls.saves.length}`,
        });
        value = document;
      } else if (action === "publish") {
        controls.publishes.push(query);
        for (const expectation of query.expect)
          documents.find((doc) => doc.id === expectation.id).state = "published";
        value = {
          documents: query.expect.map((doc) => ({
            collection: query.collection,
            id: doc.id,
            change: "update",
          })),
        };
      } else if (action === "rename") {
        assert.ok(document);
        if (documents.some((doc) => doc.id === query.to))
          return route.fulfill({
            status: 409,
            json: {
              t: "s",
              i,
              e: { status: 409, code: "CONTENT_RENAME_TARGET_EXISTS", message: "This id is already taken." },
            },
          });
        controls.renames.push(query);
        Object.assign(document, { id: query.to, path: `content/en/${query.to}.md`, pendingRename: true, state: "draft" });
        value = document;
      } else if (action === "revisions") value = { revisions: [] };
      else value = null;
    } else return route.continue();
    return route.fulfill({ json: { t: "s", i, r: value } });
  });
  return Object.assign(controls, { documents });
}

async function capture(page, name, selectors = []) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  const boxes = {};
  for (const selector of selectors) {
    const target = page.locator(selector).first();
    boxes[selector] = (await target.count()) ? await target.boundingBox() : null;
  }
  await page.screenshot({ path: `${output}/${name}.png` });
  await writeFile(
    `${output}/${name}.json`,
    JSON.stringify({ viewport: page.viewportSize(), boxes }, null, 2),
  );
}

test("Content hydrates Rich without changing stored Markdown", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const controls = await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    await page.waitForTimeout(3500);
    await capture(page, "rich", [".vitehub-markdown-editor"]);
    const rich = await page.locator(".tiptap").innerText();
    await page.getByRole("tab", { name: "Source", exact: true }).click();
    assert.equal(
      await page.getByRole("textbox", { name: "Markdown body", exact: true }).inputValue(),
      body,
    );
    assert.ok(
      rich.includes("July and August"),
      `Rich body is blank while Source has ${body.length} characters. Browser errors: ${errors.join("; ")}`,
    );
    await page.getByRole("tab", { name: "Rich", exact: true }).click();
    assert.equal(await page.locator(".tiptap").getAttribute("contenteditable"), "true");
    assert.equal(
      controls.saves.length,
      0,
      "Hydration must not autosave or normalize the stored body",
    );
    await page.getByRole("tab", { name: "Rich", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("July in Thailand, updated");
    await page.waitForFunction(() => document.body.innerText.includes("Changed"));
    assert.equal(controls.saves.at(-1).body, body, "A title edit must keep the stored Markdown");
    const tableBody =
      "## Trains\n\n| Route | Time |\n| --- | --- |\n| Bangkok | 09:00 |\n\n| Ticket | Price |\n| --- | --- |\n| Local | 20 |\n";
    controls.documents[1].body = tableBody;
    await page.goto(`${origin}/_vitehub/content/en/document-1`);
    await page.locator(".tiptap table").first().waitFor();
    assert.equal(await page.locator(".tiptap table").count(), 2);
    assert.equal(await page.locator(".tiptap").getAttribute("contenteditable"), "true");
    await page.getByRole("tab", { name: "Source", exact: true }).click();
    assert.equal(
      await page.getByRole("textbox", { name: "Markdown body", exact: true }).inputValue(),
      tableBody,
    );
    assert.equal(controls.saves.length, 1, "Loading tables must not save a replacement body");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("The link input names internal paths and saves one", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.locator(".tiptap").waitFor();
    await page.locator(".tiptap p").first().click({ clickCount: 3 });
    await page.getByRole("button", { name: "Link", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Link URL", exact: true });
    assert.equal(await input.getAttribute("placeholder"), "Paste a link, or /about");
    await input.fill("/about");
    await page.getByRole("button", { name: "Apply link", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.tiptap a[href="/about"]'));
    await page.waitForFunction(() => document.body.innerText.includes("Changed"));
    assert.match(controls.saves.at(-1).body, /\]\(\/about\)/);
  } finally {
    await browser.close();
  }
});

test(
  "Sidebar counts follow local publishing and a document restored by another tab",
  { timeout: 120_000 },
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const controls = await fixture(page);
      await page.goto(`${origin}/_vitehub/content/en/weather`);
      const title = page.getByRole("textbox", { name: "Title", exact: true });
      await title.fill("A local draft title");
      const english = page.locator(".vitehub-console__section-link").filter({ hasText: "English" });
      await page.waitForFunction(() =>
        document.querySelector(".vitehub-console__pills")?.textContent.includes("changed"),
      );
      assert.match(await english.innerText(), /1\s+changed/);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".vitehub-console__pills")?.textContent.includes("changed"),
      );
      await title.fill("Another local draft");
      await page.waitForFunction(() =>
        document.querySelector(".vitehub-console__pills")?.textContent.includes("changed"),
      );
      Object.assign(controls.documents[0], {
        data: { ...controls.documents[0].data, title: "A local draft title" },
        state: "published",
        digest: "restored-by-another-tab",
      });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.waitForFunction(
        () => document.querySelector("textarea#field-title")?.value === "A local draft title",
      );
      assert.equal(await page.getByRole("button", { name: "Publish", exact: true }).count(), 0);
      await page.waitForFunction(
        () => !document.querySelector(".vitehub-console__pills")?.textContent.includes("changed"),
        null,
        { timeout: 3000 },
      );
      assert.doesNotMatch(await english.innerText(), /changed/);
    } finally {
      await browser.close();
    }
  },
);

test(
  "Content collection distinguishes loading, failure, retry, and empty filters",
  { timeout: 120_000 },
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      const controls = await fixture(page);
      const listGate = Promise.withResolvers();
      controls.hold.list = listGate.promise;
      await page.goto(`${origin}/_vitehub/content/en`);
      await page.getByRole("textbox", { name: "Search documents" }).waitFor();
      await capture(page, "collection-loading", ["[role=tablist]", "table", "table ~ p"]);
      assert.ok(await page.getByText("Loading documents…", { exact: true }).count());
      assert.equal(
        await page
          .locator("table tbody")
          .evaluate((el) => getComputedStyle(el.querySelector("td > div")).animationName),
        "none",
      );
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await capture(page, "collection-loading-normal", ["[role=tablist]", "table", "table ~ p"]);
      delete controls.hold.list;
      listGate.resolve();
      controls.delay.list = 1500;
      assert.ok(await page.getByText("Loading documents…", { exact: true }).count());
      await page.getByRole("link", { name: "July in Thailand weather" }).waitFor();
      const tabs = await page.getByRole("tablist").boundingBox();
      await capture(page, "collection-loaded", ["[role=tablist]", "table"]);
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await capture(page, "collection-dark", ["[role=tablist]", "table"]);
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      controls.fail.list = true;
      await page.getByRole("tab", { name: /^Drafts/ }).click();
      await page.getByRole("button", { name: "Try again" }).waitFor();
      await capture(page, "collection-error", ["[role=alert]"]);
      controls.fail.list = false;
      await page.getByRole("button", { name: "Try again" }).focus();
      await page.keyboard.press("Enter");
      assert.ok(await page.getByText("Loading documents…", { exact: true }).count());
      await page.getByText("No drafts", { exact: true }).waitFor();
      await page.getByRole("tab", { name: /^All/ }).click();
      await page.getByRole("link", { name: "July in Thailand weather" }).waitFor();
      await page.getByRole("textbox", { name: "Search documents" }).fill("No such document");
      await page.getByText("No matching documents", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Clear filters" }).click();
      await page.getByRole("link", { name: "July in Thailand weather" }).waitFor();
      assert.equal((await page.getByRole("tablist").boundingBox()).x, tabs.x);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("tab", { name: /^All/ }).focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.activeElement?.textContent.includes("Published"));
      const publishedTab = await page.getByRole("tab", { name: /^Published/ }).boundingBox();
      assert.ok(
        publishedTab.x + publishedTab.width <= 390,
        "Keyboard focus must reveal the full tab",
      );
      await capture(page, "collection-mobile", ["[role=tablist]", "table"]);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "The mobile page must not overflow",
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "Console and document loading recover without losing the requested route",
  { timeout: 120_000 },
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const controls = await fixture(page);
      const bootGate = Promise.withResolvers();
      controls.hold["sections.list"] = bootGate.promise;
      controls.delay["definitions.list"] = 2500;
      controls.fail["definitions.list"] = true;
      controls.delay.get = 2000;
      controls.fail.get = true;
      await page.goto(`${origin}/_vitehub/content/en/weather`, { waitUntil: "domcontentloaded" });
      await page.getByText("Opening Console…", { exact: true }).waitFor();
      await page.locator(".motion-safe\\:animate-spin").first().waitFor();
      assert.notEqual(
        await page
          .locator(".motion-safe\\:animate-spin")
          .first()
          .evaluate((el) => getComputedStyle(el).animationName),
        "none",
      );
      await capture(page, "console-loading");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await capture(page, "console-loading-reduced");
      assert.ok(
        await page
          .locator(".motion-safe\\:animate-spin")
          .evaluateAll((elements) =>
            elements.every((el) => getComputedStyle(el).animationName === "none"),
          ),
      );
      delete controls.hold["sections.list"];
      bootGate.resolve();
      await page.getByText("Loading collections…", { exact: true }).waitFor();
      await capture(page, "collections-loading");
      await page.getByRole("heading", { name: "Couldn't load collections" }).waitFor();
      controls.fail["definitions.list"] = false;
      controls.delay["definitions.list"] = 0;
      await page.getByRole("button", { name: "Try again" }).last().click();
      await page.getByText("Loading document…", { exact: true }).first().waitFor();
      await capture(page, "document-loading");
      await page.getByRole("heading", { name: "Couldn't open this document" }).waitFor();
      controls.fail.get = false;
      await page.getByRole("button", { name: "Try again" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
      await page.waitForFunction(() =>
        document.querySelector(".tiptap")?.textContent.includes("July and August"),
      );
      assert.ok(page.url().endsWith("/content/en/weather"));
      assert.equal(controls.saves.length, 0);
    } finally {
      await browser.close();
    }
  },
);

test(
  "Rich and Source keep pending edits; save and publish failures stay recoverable on mobile",
  { timeout: 120_000 },
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const controls = await fixture(page);
      await page.goto(`${origin}/_vitehub/content/en/weather`);
      await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
      await page.getByRole("tab", { name: "Rich", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(
        await page.getByRole("tab", { name: "Source", exact: true }).getAttribute("aria-selected"),
        "true",
      );
      await page
        .getByRole("textbox", { name: "Markdown body", exact: true })
        .fill(`${body}\nA source edit.\n`);
      await page.getByRole("tab", { name: "Source", exact: true }).focus();
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(() =>
        document.querySelector(".tiptap")?.textContent.includes("A source edit."),
      );
      await page.locator(".tiptap").press("ControlOrMeta+End");
      await page.keyboard.type(" Pending rich edit.");
      await page.getByRole("tab", { name: "Source", exact: true }).click();
      assert.ok(
        (
          await page.getByRole("textbox", { name: "Markdown body", exact: true }).inputValue()
        ).includes("Pending rich edit."),
      );
      controls.fail.save = true;
      await page
        .getByRole("textbox", { name: "Markdown body", exact: true })
        .fill(`${body}\nKeep this after a failure.\n`);
      await page.getByRole("button", { name: "Not saved · retry" }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, "save-error-mobile");
      assert.ok(await page.getByRole("button", { name: "Not saved · retry" }).isVisible());
      controls.fail.save = false;
      controls.delay.save = 1500;
      await page.getByRole("button", { name: "Not saved · retry" }).click();
      await page.getByText("Saving…", { exact: true }).waitFor();
      await capture(page, "saving-mobile");
      await page.getByRole("button", { name: "Publish", exact: true }).waitFor();
      await page.waitForFunction(() => document.body.innerText.includes("Changed"));
      assert.equal(controls.saves.at(-1).body, `${body}\nKeep this after a failure.\n`);
      controls.delay.publish = 1500;
      controls.fail.publish = true;
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.getByText("Publishing…", { exact: true }).waitFor();
      await capture(page, "publishing-mobile");
      await page.getByText("Publishing…", { exact: true }).waitFor({ state: "hidden" });
      assert.equal(controls.publishes.length, 0);
      assert.ok(
        (
          await page.getByRole("textbox", { name: "Markdown body", exact: true }).inputValue()
        ).includes("Keep this after a failure."),
      );
      controls.fail.publish = false;
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.getByText("Publishing…", { exact: true }).waitFor({ state: "hidden" });
      assert.equal(controls.publishes.length, 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.keyboard.press("ControlOrMeta+/");
      await page.locator(".tiptap").waitFor({ state: "visible" });
      await capture(page, "rich-mobile");
    } finally {
      await browser.close();
    }
  },
);

test("Publishing stays reachable beside the document preview", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    Object.assign(controls.documents[0], { state: "changed", url: "/weather" });
    await page.route(url => url.pathname === "/weather", route => route.fulfill({ contentType: "text/html", body: "<h1>Weather</h1>" }));
    await page.goto(`${origin}/_vitehub/content/en/weather?preview`);
    const splitter = page.getByRole("separator", { name: "Resize the preview" });
    await splitter.waitFor();
    const preview = page.getByRole("region", { name: "Page preview" });
    await page.setViewportSize({ width: 1024, height: 800 });
    await preview.getByRole("button", { name: "Editor" }).waitFor({ timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 800 });
    const badge = await preview.getByRole("status").boundingBox();
    const tabs = await preview.getByRole("tablist", { name: "Preview" }).boundingBox();
    assert.ok(badge.y + badge.height <= tabs.y, "Preview status stays above the tabs on a phone");
    await page.setViewportSize({ width: 1280, height: 800 });
    await splitter.waitFor();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".vitehub-console__pills")?.textContent.includes("changed"));
    assert.equal(controls.publishes.length, 1);
  } finally {
    await browser.close();
  }
});

test("Schedule publishing draws the date and time as outlined fields", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    controls.documents[0].state = "changed";
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    await page.getByRole("button", { name: "More publish options" }).click();
    await page.getByRole("menuitem", { name: /Schedule/ }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule publishing" });
    await dialog.waitFor();
    await capture(page, "schedule-dialog");
    const fields = await dialog.locator('[data-console="date-input"]').evaluateAll((inputs) =>
      inputs.map((input) => ({
        ring: getComputedStyle(input).boxShadow,
        background: getComputedStyle(input).backgroundColor,
        segments: [...input.querySelectorAll('[data-console="date-segment"]')].map((segment) => ({
          type: segment.dataset.type,
          width: segment.getBoundingClientRect().width,
        })),
      })),
    );
    assert.equal(fields.length, 2);
    for (const field of fields) {
      assert.notEqual(field.ring, "none", "the field has an outline ring");
      assert.notEqual(field.background, "rgba(0, 0, 0, 0)", "the field has a background");
      for (const segment of field.segments)
        assert.ok(segment.width >= (segment.type === "year" ? 44 : 36), `${segment.type} is ${segment.width}px wide`);
    }
  } finally {
    await browser.close();
  }
});

test("A schema date field opens a compact calendar that takes the focus", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  collections[0].schema.properties.date = { type: "string", format: "date" };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    controls.documents[0].data.date = "2026-10-28";
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    const field = await page.locator('[data-console="date-input"]').first().evaluate((input) => ({
      font: getComputedStyle(input).fontSize,
      height: input.getBoundingClientRect().height,
    }));
    assert.deepEqual(field, { font: "14px", height: 32 }, "the field keeps the medium size of the form");
    const trigger = page.getByRole("button", { name: "Pick date from a calendar" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const grid = page.locator('[data-console="calendar-grid"]');
    await grid.waitFor();
    await capture(page, "schema-date-calendar");
    const calendar = await grid.evaluate((table) => {
      const content = table.closest("[data-console='popover-content'], [popover]") ?? table.parentElement;
      return {
        width: content.getBoundingClientRect().width,
        focusInside: content.contains(document.activeElement),
        weekdays: [...table.querySelectorAll('[data-console="calendar-weekday"]')].map((cell) => cell.getBoundingClientRect().left),
      };
    });
    assert.ok(calendar.focusInside, "the calendar takes the focus");
    assert.ok(calendar.width < 400, `the calendar is ${calendar.width}px wide`);
    assert.equal(calendar.weekdays.length, 7);
    assert.equal(new Set(calendar.weekdays.map(Math.round)).size, 7, "each weekday has its own column");
    await page.keyboard.press("Escape");
    await grid.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((button) => button === document.activeElement), true, "Escape returns the focus");
  } finally {
    delete collections[0].schema.properties.date;
    await browser.close();
  }
});

test("A new document shows its file path while the title is typed", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en`);
    await page.getByRole("button", { name: "New" }).first().click();
    const hint = page.locator("#field-id-hint");
    await hint.waitFor();
    assert.equal(await hint.innerText(), "content/en/hello-world.md");
    await capture(page, "new-file-path-empty", ["#field-id-hint"]);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("My first post");
    assert.equal(await hint.innerText(), "content/en/my-first-post.md");
    await capture(page, "new-file-path-title", ["#field-id-hint"]);
    await page.locator("#field-id").fill("custom");
    assert.equal(await hint.innerText(), "content/en/custom.md");
  } finally {
    await browser.close();
  }
});

test("The File row renames a document with Enter, cancels with Esc, and names a taken id", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    const file = page.getByRole("button", { name: "content/en/weather.md" });
    const input = page.getByRole("textbox", { name: "File", exact: true });
    await file.click();
    assert.equal(await input.inputValue(), "weather");
    assert.equal(await input.evaluate((element) => element === document.activeElement), true, "the input takes the focus");
    assert.equal(
      await page.locator("#field-file-hint").innerText(),
      "Enter to rename, Esc to cancel. Links to the old name will stop working.",
    );
    await input.fill("changed-my-mind");
    await page.keyboard.press("Escape");
    await file.waitFor();
    assert.equal(controls.renames.length, 0, "Esc renames nothing");

    await page.getByRole("textbox", { name: "Title", exact: true }).fill("July rain in Thailand");
    await file.click();
    await input.fill("document-1");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#field-file-error").innerText(), "Already taken");
    assert.equal(controls.renames.length, 0);

    await input.fill("rainy-season");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${origin}/_vitehub/content/en/rainy-season`);
    await page.getByRole("button", { name: "content/en/rainy-season.md" }).waitFor();
    assert.equal(controls.renames.length, 1);
    const saved = controls.saves.at(-1);
    assert.equal(saved?.data.title, "July rain in Thailand", "the pending edit saves first");
    assert.deepEqual(
      { id: controls.renames[0].id, to: controls.renames[0].to, ifDigest: controls.renames[0].ifDigest },
      { id: "weather", to: "rainy-season", ifDigest: `saved-${controls.saves.length}` },
    );
    await page.getByRole("button", { name: "Review rename in collection" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Publish", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Review rename in collection" }).click();
    await page.waitForURL(`${origin}/_vitehub/content/en`);
    assert.equal(controls.publishes.length, 0, "reviewing the rename does not publish either side");
  } finally {
    await browser.close();
  }
});

test("The rename hint and the delete dialog name the documents that link here", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page, collections.map(collection => collection.name === "en" ? { ...collection, locales: ["en", "es"] } : collection));
    controls.usedIn.weather = [
      { collection: "en", id: "document-1", title: "Document 1" },
      { collection: "en", id: "document-2", title: "Document 2" },
      { collection: "en", id: "document-2", title: "Documento 2", locale: "es" },
    ];
    await page.goto(`${origin}/_vitehub/content/en/weather`);
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    await page.getByRole("button", { name: "content/en/weather.md" }).click();
    assert.equal(
      await page.locator("#field-file-hint").innerText(),
      "Enter to rename, Esc to cancel. 2 documents link here. They keep the old name until you change them.",
    );
    await page.keyboard.press("Escape");
    await capture(page, "links-rename-hint", ["#field-file-hint"]);

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText("2 documents link here. Deleting this version may change which language the links open or make the target unavailable.").waitFor();
    const links = dialog.getByRole("list", { name: "Documents that link here" }).getByRole("link");
    assert.deepEqual(await links.allInnerTexts(), ["Document 1", "Document 2", "Documento 2 · Spanish"]);
    assert.equal(await links.first().getAttribute("href"), "/_vitehub/content/en/document-1");
    await capture(page, "links-delete-dialog", ["[role=alertdialog]"]);
    await links.nth(1).click();
    await page.waitForURL(`${origin}/_vitehub/content/en/document-2`);
    await dialog.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "content/en/document-2.md" }).click();
    assert.equal(
      await page.locator("#field-file-hint").innerText(),
      "Enter to rename, Esc to cancel. Links to the old name will stop working.",
    );
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByText(/is removed from the draft/).waitFor();
    assert.equal(await dialog.getByRole("list").count(), 0, "a document without links lists none");
    await page.goto(`${origin}/_vitehub/content/en/weather?locale=es`);
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByText(/Deleting this version may change which language/).waitFor();
    await dialog.getByRole("link", { name: "Documento 2 · Spanish" }).click();
    await page.waitForURL(`${origin}/_vitehub/content/en/document-2?locale=es`);
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    assert.ok(controls.reads.some(query => query.id === "document-2" && query.locale === "es"));
  } finally {
    await browser.close();
  }
});

async function openSchemaFields(browser, { properties, required = [], data = {}, documents = [], width = 1280, hasTouch = false, state = "published" }) {
  const schema = collections[0].schema;
  const restore = { properties: schema.properties, required: schema.required };
  schema.properties = { ...schema.properties, ...properties };
  schema.required = [...schema.required, ...required];
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch });
  const controls = await fixture(page);
  Object.assign(controls.documents[0].data, data);
  controls.documents.push(...documents);
  controls.documents[0].state = state;
  await page.goto(`${origin}/_vitehub/content/en/weather`);
  await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
  Object.assign(schema, restore);
  return { controls, page };
}

async function savedData(controls, check) {
  for (let tries = 0; tries < 100 && !check(controls.saves.at(-1)?.data ?? {}); tries++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  return controls.saves.at(-1)?.data ?? {};
}

test("Schema field labels keep acronyms", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await openSchemaFields(browser, {
      properties: { seoTitle: { type: "string" }, ogImage: { type: "string" }, canonicalUrl: { type: "string", title: "Canonical address" } },
      data: { seoTitle: "July in Thailand", ogImage: "/og/weather.png", canonicalUrl: "https://example.com/weather" },
    });
    const labels = await page.locator("label[for^='field-']").allInnerTexts();
    for (const label of ["SEO title", "OG image", "Canonical address"]) assert.ok(labels.includes(label), `${label} in ${labels.join(", ")}`);
  } finally {
    await browser.close();
  }
});

test("A new document shows its file path while the title is typed", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en`);
    await page.getByRole("button", { name: "New" }).first().click();
    const hint = page.locator("#field-id-hint");
    await hint.waitFor();
    assert.equal(await hint.innerText(), "content/en/hello-world.md");
    await capture(page, "new-file-path-empty", ["#field-id-hint"]);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("How to plan and publish your first product launch with a small team");
    const id = page.locator("#field-id");
    const slug = "how-to-plan-and-publish-your-first-product-launch-with-a-small-team";
    assert.equal(await id.inputValue(), slug);
    assert.equal(await hint.innerText(), `content/en/${slug}.md`);
    assert.equal(await id.getAttribute("aria-describedby"), "field-id-hint");
    const inputBox = await id.boundingBox();
    const hintBox = await hint.boundingBox();
    assert.ok(inputBox && hintBox && hintBox.y >= inputBox.y + inputBox.height, "The path must sit below the ID input");
    await capture(page, "new-file-path-title", ["#field-id-hint"]);
    const longId = "a".repeat(120);
    await id.fill(longId);
    assert.equal(await hint.innerText(), `content/en/${longId}.md`);
    assert.ok(await hint.evaluate((element) => element.scrollWidth <= element.clientWidth), "A long path must wrap within its row");
    await id.fill("custom");
    assert.equal(await hint.innerText(), "content/en/custom.md");
  } finally {
    await browser.close();
  }
});

test("A media field uploads a dropped or pasted file and refuses a file of the wrong type", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...(output ? { recordVideo: { dir: `${output}/video`, size: { width: 1280, height: 800 } } } : {}) });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page);
    const uploads = [];
    const cover = { "x-vitehub-blob": { kind: "image" }, type: "object" };
    const mediaCollection = {
      ...collections[0],
      name: "media-docs",
      label: "Media docs",
      schema: { ...collections[0].schema, properties: { ...collections[0].schema.properties, cover } },
    };
    await page.route("**/_vitehub/rpc", async (route) => {
      const { m: operation, a: [input = {}], i } = route.request().postDataJSON();
      let value;
      if (operation === "sections.list")
        value = {
          sections: ["content"],
          contributions: [{ ...contribution, pages: [{ id: "media", label: "Media", icon: "i-lucide-image", view: { kind: "media-library" } }] }],
          projectName: "Content playground",
          scoped: true,
          auth: false,
        };
      else if (operation === "definitions.list")
        value = { section: "content", kind: "document-editor", collections: [mediaCollection] };
      else if (operation === "media.action" && input.action === "info")
        value = { access: { manage: true, read: true, write: true }, served: "/media/", store: "default" };
      else if (operation === "media.action" && input.action === "get") value = null;
      else if (operation === "media.upload") {
        const [file] = input.files;
        uploads.push(file.filename);
        value = {
          uploads: [{
            duplicate: false,
            file: { contentType: file.contentType, createdAt: "2026-10-28T10:00:00.000Z", name: file.filename, pathname: `images/${file.filename}`, size: 1, updatedAt: "2026-10-28T10:00:00.000Z" },
          }],
        };
      } else return route.fallback();
      return route.fulfill({ json: { t: "s", i, r: value } });
    });
    await page.goto(`${origin}/_vitehub/content/media-docs/weather`);
    await page.getByRole("button", { name: "Show 1 more" }).click();
    const field = page.locator(".vitehub-media-field");
    await field.waitFor();
    const send = (type, name, mime) =>
      field.evaluate(
        (element, [kind, filename, contentType]) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File(["x"], filename, { type: contentType }));
          const init = { bubbles: true, cancelable: true };
          const event = kind === "paste" ? new ClipboardEvent("paste", { ...init, clipboardData: transfer }) : new DragEvent(kind, { ...init, dataTransfer: transfer });
          (kind === "paste" ? element.ownerDocument.body : element).dispatchEvent(event);
        },
        [type, name, mime],
      );
    await captureMatrix(page, "media-field-idle", [".vitehub-media-field"]);
    await send("dragover", "cover.png", "image/png");
    await page.waitForTimeout(200);
    assert.equal(await field.getAttribute("data-dragging"), "true");
    assert.ok((await field.innerText()).includes("Drop to upload"));
    await captureMatrix(page, "media-field-dragging", [".vitehub-media-field"]);
    await page.waitForTimeout(600);
    await send("drop", "cover.png", "image/png");
    await page.getByText("cover.png", { exact: true }).waitFor();
    await page.waitForTimeout(800);
    assert.deepEqual(uploads, ["cover.png"]);
    await page.getByRole("button", { name: "Remove cover" }).click({ force: true });
    await field.locator("#field-cover").focus();
    await send("paste", "pasted.png", "image/png");
    await page.getByText("pasted.png", { exact: true }).waitFor();
    assert.deepEqual(uploads, ["cover.png", "pasted.png"]);
    await page.getByRole("button", { name: "Remove cover" }).click({ force: true });
    await send("drop", "notes.pdf", "application/pdf");
    await page.getByText("notes.pdf is not an image.").waitFor();
    assert.deepEqual(uploads, ["cover.png", "pasted.png"]);
    await captureMatrix(page, "media-field-refused", [".vitehub-media-field"]);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

async function captureMatrix(page, name, selectors = []) {
  for (const scheme of ["light", "dark"])
    for (const width of [1280, 390]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
      await page.waitForTimeout(300);
      await capture(page, `${name}-${scheme}-${width}`, selectors);
    }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("A collection header opens a read-only list of its fields", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page);
    await page.goto(`${origin}/_vitehub/content/en`);
    await page.getByText("July in Thailand").first().waitFor();
    await captureMatrix(page, "fields-closed");
    await page.getByRole("button", { name: "Fields of English" }).click();
    const list = page.getByRole("list", { name: "Fields of English" });
    await list.waitFor();
    const rows = (await list.locator("li").allInnerTexts()).map((row) => row.replace(/\s+/g, " "));
    assert.deepEqual(rows, ["Title title Text", "Description description Text, optional"]);
    const popover = page.locator(".console-popover");
    assert.ok((await popover.innerText()).includes("Defined in code. Change the fields of this collection to change this form."));
    assert.ok((await popover.innerText()).includes("content/en/**/*.md"));
    await captureMatrix(page, "fields");
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("A collection with a default sort opens its list in that order", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const sortField = "title:sort";
    const controls = await fixture(page, collections.map(collection => collection.name === "es" ? {
      ...collection,
      sort: { field: sortField, direction: "desc" },
      schema: {
        ...collection.schema,
        properties: { ...collection.schema.properties, [sortField]: { type: "string" } },
      },
    } : collection));
    for (const document of controls.documents) {
      document.collection = "es";
      document.path = `content/es/${document.id}.md`;
      document.data[sortField] = document.data.title;
    }
    await page.goto(`${origin}/_vitehub/content/es`);
    await page.getByText("July in Thailand").first().waitFor();
    assert.deepEqual(controls.lists[0], { field: sortField, direction: "desc" });
    const titles = await page.locator("tbody td > a > span:first-child > span:first-child").allInnerTexts();
    assert.deepEqual(titles.slice(0, 3), ["July in Thailand", "Document 8", "Document 7"]);
    await page.getByRole("button", { name: "Fields of Español" }).click();
    assert.ok((await page.locator(".console-popover").innerText()).includes("Sorted by"));
    assert.ok((await page.locator(".console-popover").innerText()).includes(`${sortField} desc`));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("The dashboard lists the documents edited last under each collection", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture(page);
    const recent = ["document-3", "document-2", "weather"].map((id, index) => ({
      id,
      title: id === "weather" ? "July in Thailand" : `Document ${id.slice(-1)}`,
      updatedAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(),
    }));
    await page.route("**/_vitehub/rpc", async (route) => {
      const { m: operation, a: [input = {}], i } = route.request().postDataJSON();
      if (operation === "sections.list")
        return route.fulfill({
          json: {
            t: "s",
            i,
            r: {
              sections: ["content"],
              contributions: [{ ...contribution, pages: [{ id: "overview", label: "Overview", icon: "i-lucide-layout-dashboard", index: true, view: { kind: "document-dashboard" } }] }],
              projectName: "Content playground",
              scoped: true,
              auth: false,
            },
          },
        });
      if (operation !== "documents.action" || input.action !== "overview") return route.fallback();
      const value = {
        collections: collections.map((collection) => ({
          name: collection.name,
          states: { draft: 0, changed: 0, published: 9, deleted: 0 },
          changes: [],
          scheduled: [],
          recent: collection.name === "en" ? recent : [],
        })),
        activity: [],
      };
      return route.fulfill({ json: { t: "s", i, r: value } });
    });
    await page.goto(`${origin}/_vitehub/content`);
    await page.getByText("Collections", { exact: true }).first().waitFor();
    await page.getByText("9 published").first().waitFor();
    await page.waitForTimeout(800);
    await captureMatrix(page, "recent");
    const list = page.getByRole("list", { name: "Recently edited in English" });
    await list.waitFor();
    assert.deepEqual(
      (await list.locator("li").allInnerTexts()).map((row) => row.replace(/\s+/g, " ")),
      ["Document 3 1h ago", "Document 2 2h ago", "July in Thailand 3h ago"],
    );
    assert.equal(await page.getByRole("list", { name: "Recently edited in Español" }).count(), 0);
    assert.ok(await page.getByText("Recent activity", { exact: true }).count());
    await list.getByRole("link", { name: /Document 3/ }).click();
    await page.waitForURL("**/content/en/document-3");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("URL and email fields use their own input type without the browser bubble", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await openSchemaFields(browser, {
      properties: { website: { type: "string", format: "uri", maxLength: 2048 }, contact: { type: "string", format: "email", maxLength: 254 } },
      data: { website: "https://example.com", contact: "team@example.com" },
    });
    const attributes = (selector) => page.locator(selector).evaluate((input) => ({
      type: input.type,
      inputmode: input.inputMode,
      autocomplete: input.autocomplete,
      maxLength: input.maxLength,
      validates: Boolean(input.form && !input.form.noValidate),
    }));
    assert.deepEqual(await attributes("#field-website"), { type: "url", inputmode: "url", autocomplete: "url", maxLength: 2048, validates: false });
    assert.deepEqual(await attributes("#field-contact"), { type: "email", inputmode: "email", autocomplete: "email", maxLength: 254, validates: false });
    await page.locator("#field-website").fill("example dot com");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#field-website-error").innerText(), "Website must be a valid URL.");
    await page.locator("#field-contact").fill("team");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#field-contact-error").innerText(), "Contact must be a valid email address.");
  } finally {
    await browser.close();
  }
});

test("A small enum is a segmented control with no silent default", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  const properties = {
    status: { type: "string", enum: ["draft", "review", "live"] },
    category: { type: "string", enum: ["guide", "release"], default: "guide" },
    level: { enum: [1, "1"], default: 1 },
  };
  try {
    const { controls, page } = await openSchemaFields(browser, {
      properties, required: ["status"], data: { category: "release", level: 1 }, state: "changed",
    });
    const status = page.getByRole("radiogroup", { name: "Status" });
    assert.equal(await status.getByRole("radio").count(), 3);
    assert.equal(await status.locator("[aria-checked='true']").count(), 0, "a required field with no value shows no option as chosen");
    assert.equal(await page.locator("label[for='field-status'] .bg-error").count(), 1, "the red dot stays");
    assert.equal(await page.getByRole("radiogroup", { name: "Category" }).getByRole("radio", { name: "release" }).getAttribute("aria-checked"), "true");
    controls.fail.publish = {
      status: 422, code: "CONTENT_INVALID", message: "Invalid content",
      details: { issues: [{ path: ["status"], message: "Choose a status." }] },
    };
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.locator("#field-status-error").waitFor();
    await page.locator("#field-status [role='radio']:focus").waitFor();
    assert.equal(await status.getByRole("radio", { name: "draft" }).evaluate((radio) => radio === document.activeElement), true);
    assert.equal(await status.getAttribute("aria-describedby"), "field-status-error");
    await status.getByRole("radio", { name: "review" }).click();
    assert.equal(await status.getByRole("radio", { name: "review" }).getAttribute("aria-checked"), "true");
    await page.keyboard.press("ArrowRight");
    const live = status.getByRole("radio", { name: "live" });
    assert.equal(await live.getAttribute("aria-checked"), "true");
    assert.equal(await live.evaluate((radio) => radio === document.activeElement), true);
    assert.equal((await savedData(controls, (data) => data.status === "live")).status, "live");
    assert.equal(await page.locator("label[for='field-status'] .bg-error").count(), 0);
    const levels = page.getByRole("radiogroup", { name: "Level" });
    assert.equal(await levels.locator("[aria-checked='true']").count(), 1);
    await levels.getByRole("radio").nth(1).click();
    assert.deepEqual(await levels.getByRole("radio").evaluateAll((radios) => radios.map((radio) => radio.getAttribute("aria-checked"))), ["false", "true"]);
    assert.equal((await savedData(controls, (data) => data.level === "1")).level, "1");
    await page.close();

    const narrow = await openSchemaFields(browser, {
      properties: { status: { type: "string", enum: ["WORKSHOP", "COMMUNITY", "WEBINAR"] } },
      required: ["status"], width: 390, hasTouch: true,
    });
    assert.equal(await narrow.page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const fit = await narrow.page.getByRole("radiogroup", { name: "Status" }).evaluate((group) => ({
      right: Math.max(...[group, ...group.querySelectorAll("[role='radio']")].map((element) => element.getBoundingClientRect().right)),
      row: group.closest("[data-vitehub-field]").getBoundingClientRect().right,
      overflow: group.scrollWidth > group.clientWidth,
    }));
    assert.ok(fit.right <= fit.row, `the control ends at ${fit.right}px inside a row that ends at ${fit.row}px`);
    assert.equal(fit.overflow, false, "the option labels do not overflow the control");
  } finally {
    await browser.close();
  }
});

test("Many enum values are chosen as checkboxes or one menu in schema order", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  const topics = Array.from({ length: 20 }, (_, index) => `topic-${index + 1}`);
  try {
    const { controls, page } = await openSchemaFields(browser, {
      properties: {
        channels: { type: "array", uniqueItems: true, items: { type: "string", enum: ["email", "sms", "push"] } },
        topics: { type: "array", uniqueItems: true, items: { type: "string", enum: topics } },
        repeats: { type: "array", items: { type: "string", enum: ["email", "sms", "push"] } },
      },
      required: ["channels"],
      data: { channels: ["fax"], topics: ["retired", "topic-3"], repeats: ["email", "email", "sms"] },
    });
    const channels = page.getByRole("group", { name: "Channels" });
    assert.equal(await channels.getByRole("checkbox").count(), 3);
    await channels.getByRole("checkbox", { name: "push" }).click();
    await channels.getByRole("checkbox", { name: "email" }).click();
    assert.deepEqual((await savedData(controls, (data) => data.channels?.length === 3)).channels, ["email", "push", "fax"]);
    await page.getByRole("button", { name: "Remove fax" }).click();
    assert.deepEqual((await savedData(controls, (data) => data.channels?.length === 2)).channels, ["email", "push"]);

    const trigger = page.locator("#field-topics");
    assert.deepEqual(await trigger.locator("[data-console='select-chip']").allInnerTexts(), ["topic-3"]);
    await trigger.click();
    const list = page.locator("[data-console='select-content']");
    await list.waitFor();
    assert.equal(await list.getByRole("option").count(), 20);
    await list.getByRole("option", { name: "topic-12" }).click();
    await list.getByRole("option", { name: "topic-1", exact: true }).click();
    await page.keyboard.press("Escape");
    assert.deepEqual((await savedData(controls, (data) => data.topics?.length === 4)).topics, ["topic-1", "topic-3", "topic-12", "retired"]);
    await page.getByRole("button", { name: "Remove retired" }).click();
    assert.deepEqual((await savedData(controls, (data) => data.topics?.length === 3)).topics, ["topic-1", "topic-3", "topic-12"]);
    assert.deepEqual(await trigger.locator("[data-console='select-chip']").allInnerTexts(), ["topic-1", "topic-3", "topic-12"]);

    const repeatRows = page.getByRole("list", { name: "Repeats" });
    const lastRow = repeatRows.getByRole("listitem").last();
    await lastRow.getByRole("radio", { name: "push" }).click();
    assert.deepEqual((await savedData(controls, (data) => data.repeats?.at(-1) === "push")).repeats, ["email", "email", "push"]);
  } finally {
    await browser.close();
  }
});

test("A color field pairs a swatch picker with a hex input", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const { controls, page } = await openSchemaFields(browser, {
      properties: { accent: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", "x-vitehub-color": true } },
      required: ["accent"],
      data: { accent: "#1E90FF" },
    });
    const accent = page.locator("#field-accent");
    const swatch = page.getByLabel("Pick accent");
    assert.equal(await accent.inputValue(), "#1E90FF");
    assert.equal(await swatch.inputValue(), "#1e90ff");
    await accent.selectText();
    await page.keyboard.insertText("#11223380");
    assert.equal(await accent.inputValue(), "#11223380");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#field-accent-error").innerText(), "Accent must be a hex color with six digits after the #.");
    assert.equal(await swatch.getAttribute("data-empty"), "");
    await swatch.fill("#ff6600");
    assert.equal(await accent.inputValue(), "#ff6600");
    assert.equal(await page.locator("#field-accent-error").count(), 0);
    assert.equal((await savedData(controls, (data) => data.accent === "#ff6600")).accent, "#ff6600");
    assert.equal(await swatch.getAttribute("data-empty"), null);
  } finally {
    await browser.close();
  }
});

async function withMarkdownSettings(data, check) {
  const browser = await chromium.launch({ headless: true });
  const settings = {
    name: "settings",
    label: "Settings",
    kind: "singleton",
    document: "settings",
    format: "json",
    path: "content/settings.json",
    titleField: "title",
    access: { read: true, write: true, publish: true },
    schema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        hours: { type: "string", contentMediaType: "text/markdown", "x-vitehub-markdown": true },
      },
      required: ["title"],
    },
  };
  collections.push(settings);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const controls = await fixture(page);
    controls.documents.push({
      id: "settings",
      collection: "settings",
      path: "content/settings.json",
      data: { title: "Cafe", ...data },
      body: "",
      digest: "digest-settings",
      revision: "revision-1",
      state: "published",
      updatedAt: "2026-10-28T10:00:00.000Z",
    });
    await page.goto(`${origin}/_vitehub/content/settings`);
    await check(page, controls);
  } finally {
    collections.splice(collections.indexOf(settings), 1);
    await browser.close();
  }
}

test("A Markdown field on a JSON singleton saves the formatted text and reloads it unchanged", { timeout: 120_000 }, async () => {
  await withMarkdownSettings({}, async (page, controls) => {
    const hours = page.getByRole("textbox", { name: "Hours", exact: true });
    await hours.waitFor();
    const row = await page.locator("[data-vitehub-field='field-hours']").evaluate((element) => ({
      label: element.querySelector("label").getBoundingClientRect(),
      editor: element.querySelector(".vitehub-markdown-editor").getBoundingClientRect(),
      form: element.parentElement.getBoundingClientRect(),
    }));
    assert.ok(row.editor.top >= row.label.bottom, "the label sits above the editor");
    assert.ok(row.editor.width >= row.form.width - 1, `the editor takes the full row: ${row.editor.width}px of ${row.form.width}px`);

    await hours.click();
    await page.keyboard.type("Open daily");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Control+B");
    await page.keyboard.press("End");
    const saved = (await savedData(controls, (data) => data.hours?.includes("**"))).hours;
    assert.equal(saved, "**Open daily**\n");
    assert.equal(controls.documents.at(-1).data.hours, saved);
    const count = controls.saves.length;

    await page.reload();
    await hours.waitFor();
    await page.locator("[data-vitehub-field='field-hours'] strong").waitFor();
    assert.equal(await hours.innerText(), "Open daily");
    await page.waitForTimeout(1500);
    assert.equal(controls.saves.length, count, "opening the field does not rewrite the stored Markdown");
  });
});

test("A Markdown field can edit source the rich editor cannot preserve", { timeout: 120_000 }, async () => {
  const original = "* Main hours\n\n+ Holiday hours\n";
  await withMarkdownSettings({ hours: original }, async (page, controls) => {
    const hours = page.locator("textarea#field-hours");
    await hours.waitFor();
    assert.equal(await hours.inputValue(), original);
    assert.equal(controls.saves.length, 0);

    const edited = original.replace("Holiday hours", "Holiday hours vary");
    await hours.fill(edited);
    assert.equal((await savedData(controls, (data) => data.hours === edited)).hours, edited);
    await page.reload();
    assert.equal(await hours.inputValue(), edited);
  });
});

test("A Markdown field commits before a save shortcut or route leave", { timeout: 120_000 }, async () => {
  await withMarkdownSettings({ hours: "Open\n" }, async (page, controls) => {
    const hours = page.getByRole("textbox", { name: "Hours", exact: true }).and(page.locator("[contenteditable='true']"));
    await hours.click();
    await page.keyboard.press("End");
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(new Date(now.getTime() + 10_000));

    await page.keyboard.insertText(" daily");
    await page.keyboard.press("Control+s");
    assert.equal((await savedData(controls, (data) => data.hours === "Open daily\n")).hours, "Open daily\n");

    await hours.press("End");
    await page.keyboard.insertText(" until noon");
    assert.ok(await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      return !window.dispatchEvent(event);
    }));
    await page.getByRole("link", { name: /^English/ }).evaluate((link) => link.click());
    await page.waitForURL(/\/content\/en$/);
    assert.equal(controls.saves.at(-1)?.data.hours, "Open daily until noon\n");
  });
});

test("Short fields that follow each other share a row when the form is wide", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  const shipping = ["Shipping to continental United States", "Shipping to continental United Kingdom"];
  const fields = {
    properties: {
      date: { type: "string", format: "date" },
      summary: { type: "string", maxLength: 500 },
      featured: { type: "boolean" },
      accent: { type: "string", "x-vitehub-color": true },
      publishedAt: { type: "string", format: "date-time" },
      category: { type: "string", enum: ["guide", "release", ...shipping] },
      stage: { type: "string", enum: ["draft", "in-review", "archived"], default: "draft" },
      price: { type: "number" },
    },
    data: {
      date: "2026-07-01",
      summary: "Warm days and afternoon rain.",
      accent: "#1e90ff",
      publishedAt: "2026-07-01T09:30:00.000Z",
      category: shipping[0],
      stage: "in-review",
      price: 12,
    },
  };
  const names = ["description", "date", "summary", "featured", "accent", "publishedAt", "category", "stage", "price"];
  const pairs = [["featured", "accent"], ["publishedAt", "category"]];
  try {
    for (const width of [1280, 1024, 390]) {
      const { page } = await openSchemaFields(browser, { ...fields, width });
      const layout = await page.locator("[role='group'][aria-label='Properties']").evaluate((form, names) => ({
        form: form.getBoundingClientRect().width,
        order: [...form.querySelectorAll("[data-vitehub-field]")].map((row) => row.dataset.vitehubField),
        rows: Object.fromEntries(names.map((name) => {
          const row = form.querySelector(`[data-vitehub-field='field-${name}']`);
          const box = row.getBoundingClientRect();
          const right = Math.max(...[...row.querySelectorAll("*")].map((child) => child.getBoundingClientRect()).filter((child) => child.width).map((child) => child.right));
          return [name, { left: box.left, overflow: right - box.right, top: box.top, width: box.width }];
        })),
      }), names);
      const { form, rows } = layout;
      assert.deepEqual(layout.order, names.map((name) => `field-${name}`), "the rows follow the field order");
      for (const name of names) assert.ok(rows[name].overflow <= 0.5, `${name} at ${width}px overflows its row by ${rows[name].overflow}px`);
      const full = (name) => assert.ok(rows[name].width >= form - 1, `${name} at ${width}px is ${rows[name].width}px of ${form}px`);
      for (const name of ["description", "date", "summary", "stage", "price"]) full(name);
      if (width === 1280) assert.ok(form >= 672, `the form is ${form}px at 1280px`);
      if (form >= 672) {
        for (const [first, second] of pairs) {
          assert.equal(rows[second].top, rows[first].top, `${first} and ${second} share a row at ${width}px`);
          assert.ok(rows[second].left >= rows[first].left + rows[first].width, `${second} sits after ${first}`);
        }
        await page.locator("#field-description").focus();
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.closest("[data-vitehub-field]")?.dataset.vitehubField), "field-date");
        const category = page.locator("#field-category");
        await category.click();
        for (const name of shipping) {
          const label = page.getByRole("option", { name, exact: true }).locator("[data-console='select-item-label']");
          assert.ok(await label.evaluate((element) => element.scrollWidth <= element.clientWidth), `${name} fits in the open menu`);
        }
        await page.getByRole("option", { name: shipping[1], exact: true }).click();
        assert.match(await category.innerText(), /United Kingdom/);
      } else {
        for (const name of names) full(name);
        assert.ok(rows.date.top > rows.description.top, `the fields stack in one column at ${width}px`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("A reference field picks, searches, and opens documents, and warns about a missing one", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  const targets = ["authors", "posts"].map((name) => ({
    ...collections[0],
    name,
    label: name[0].toUpperCase() + name.slice(1),
    path: `content/${name}/*.md`,
    schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
  }));
  const documents = [
    ["authors", "ada", "Ada Lovelace"],
    ["authors", "grace", "Grace Hopper"],
    ["posts", "first-post", "First post"],
    ["posts", "second-post", "Second post"],
    ["posts", "hidden-post", "Hidden post"],
    ...Array.from({ length: 18 }, (_, index) => ["authors", `author-${index}`, `Author ${index}`]),
    ["authors", "later-author", "Later Author"],
  ].map(([collection, id, title]) => ({
    id,
    collection,
    path: `content/${collection}/${id}.md`,
    data: { title },
    ...(id === "later-author" ? { searchText: "Biography" } : {}),
    ...(id === "hidden-post" ? { denied: true } : {}),
    body: "",
    digest: `digest-${id}`,
    revision: "revision-1",
    state: "published",
    updatedAt: "2026-10-28T10:00:00.000Z",
  }));
  const author = { type: "string", minLength: 1, "x-vitehub-document": { collection: "authors" } };
  collections.push(...targets);
  try {
    const { controls, page } = await openSchemaFields(browser, {
      properties: {
        author,
        date: { type: "string", format: "date" },
        reviewer: author,
        related: { type: "array", items: { type: "string", minLength: 1, "x-vitehub-document": { collection: "posts" } } },
      },
      required: ["author"],
      data: { author: "ada", date: "2026-07-01", related: ["first-post", "gone", "hidden-post"], reviewer: "nobody" },
      documents,
    });
    const row = (name) => page.locator(`[data-vitehub-field='field-${name}']`);
    const trigger = page.locator("#field-author");
    await row("author").getByRole("link", { name: "Open Ada Lovelace" }).waitFor();
    assert.equal(await trigger.innerText(), "Ada Lovelace");
    assert.match(await row("author").getByRole("link", { name: "Open Ada Lovelace" }).getAttribute("href"), /\/content\/authors\/ada$/);
    const top = async (name) => (await row(name).boundingBox()).y;
    assert.ok(await top("author") > await top("description"), "a plain string takes its own row");
    assert.equal(await top("author"), await top("date"), "a single reference shares a row with the next short field");
    assert.ok(await top("reviewer") > await top("author"), "a third short field starts a new row");
    assert.ok(await top("related") > await top("reviewer"), "a list of references takes its own row");

    await row("reviewer").getByText("Missing", { exact: true }).waitFor();
    assert.equal(await row("reviewer").getByRole("link").count(), 0);
    await row("related").getByRole("link", { name: "First post" }).waitFor();
    await row("related").locator("[data-console='reference-row']", { hasText: "gone" }).getByText("Missing", { exact: true }).waitFor();
    const hidden = row("related").locator("[data-console='reference-row']", { hasText: "hidden-post" });
    await hidden.getByText("hidden-post", { exact: true }).waitFor();
    assert.equal(await hidden.getByRole("link").count(), 0);
    assert.equal(await hidden.getByText("Missing", { exact: true }).count(), 0);

    assert.equal(await row("author").getByRole("button", { name: "Clear author" }).count(), 0);
    await row("reviewer").getByRole("button", { name: "Clear reviewer" }).click();
    const cleared = await savedData(controls, (data) => data.author === "ada" && !("reviewer" in data));
    assert.equal(cleared.author, "ada");
    assert.ok(!("reviewer" in cleared));

    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const list = page.locator("[data-console='select-content']");
    await list.getByRole("option", { name: /Grace Hopper/ }).waitFor();
    assert.equal(await list.getByRole("option", { name: /Ada Lovelace/ }).getAttribute("aria-selected"), "true");
    assert.equal(await list.getByRole("option").count(), 20);
    await page.keyboard.press("Tab");
    await list.getByRole("button", { name: "Load more" }).and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Enter");
    await list.getByRole("option", { name: /Later Author/ }).click();
    assert.equal((await savedData(controls, (data) => data.author === "later-author")).author, "later-author");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await list.getByRole("option", { name: /Grace Hopper/ }).waitFor();
    await page.keyboard.type("grace");
    await page.waitForFunction(() => document.querySelectorAll("[data-console='select-content'] [role='option']").length === 1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal((await savedData(controls, (data) => data.author === "grace")).author, "grace");
    assert.equal(await trigger.innerText(), "Grace Hopper");
    assert.match(await row("author").getByRole("link", { name: "Open Grace Hopper" }).getAttribute("href"), /\/content\/authors\/grace$/);

    await page.locator("#field-related").click();
    await list.getByRole("option", { name: /Second post/ }).waitFor();
    assert.equal(await list.getByRole("option", { name: /First post/ }).getAttribute("aria-selected"), "true");
    assert.equal(await list.getByRole("option", { name: /First post/ }).locator("[data-console='select-item-icon']").count(), 1, "a chosen row shows a check");
    assert.equal(await list.getByRole("option", { name: /Second post/ }).locator("[data-console='select-item-icon']").count(), 0);
    await list.getByRole("option", { name: /Second post/ }).click();
    await page.keyboard.press("Escape");
    const saved = await savedData(controls, (data) => data.related?.length === 4);
    assert.deepEqual([...saved.related].sort(), ["first-post", "gone", "hidden-post", "second-post"], "a missing reference does not block the save");
    await row("related").getByRole("link", { name: "Second post" }).waitFor();

    await row("related").getByRole("button", { name: "Remove gone" }).click();
    assert.deepEqual([...(await savedData(controls, (data) => data.related?.length === 3 && !data.related.includes("gone"))).related].sort(), ["first-post", "hidden-post", "second-post"]);
    await row("related").getByRole("link", { name: "First post" }).click();
    await page.waitForURL(/\/content\/posts\/first-post$/);
  } finally {
    collections.splice(collections.indexOf(targets[0]), 2);
    await browser.close();
  }
});

test("Collection fields and metadata stay reachable on a narrow screen", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const name = "longFieldName".repeat(7);
    const label = "LongFieldLabel".repeat(7);
    const path = "content/guides/**/*.md, content/news/*.md";
    const properties = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`field${index}`, { type: "string" }]));
    await fixture(page, [{ ...collections[0], path, titleField: name, schema: { type: "object", properties: { ...properties, [name]: { type: "string", title: label } } } }]);
    await page.goto(`${origin}/_vitehub/content/en`);
    await page.getByText("July in Thailand").first().waitFor();
    await page.getByRole("button", { name: "Fields of English" }).tap();
    const popover = page.locator(".console-popover");
    await popover.waitFor();
    const bounds = await popover.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 844);
    const region = popover.getByRole("region", { name: "Fields of English" });
    if (!await region.evaluate(element => element === document.activeElement)) await page.keyboard.press("Tab");
    assert.ok(await region.evaluate(element => element === document.activeElement));
    await page.keyboard.press("End");
    await page.waitForFunction(element => element.lastElementChild.getBoundingClientRect().bottom <= element.getBoundingClientRect().bottom, await region.elementHandle());
    assert.ok(await region.evaluate(element => element.scrollTop > 0 && element.scrollWidth === element.clientWidth));
    for (const value of [label, name, path]) {
      const matches = popover.getByText(value, { exact: true });
      assert.ok(await matches.count(), value);
      for (const match of await matches.all()) assert.ok(await match.evaluate(element => element.scrollWidth === element.clientWidth), value);
    }
  } finally {
    await browser.close();
  }
});
