import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { capture, collections, fixture, origin } from "./console-content-fixture.mjs";

const component = {
  kind: "block",
  label: "Field note",
  name: "field-note",
  props: { tone: { type: "string", default: "plain" }, ":speaker": { type: "string", default: "authors.0" } },
};
const unknown = '::local-detail{ref="trail-1"}\nKeep **this**.\n::';
const body = `Intro.\n\n::field-note{tone="plain" :speaker="authors.0" :site="title"}\n## Morning\n\nWalk **slowly**.\n::\n\n${unknown}\n\nEnd.\n`;

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

function saved(page, text) {
  return page.waitForResponse(response => {
    if (!response.url().endsWith("/_vitehub/rpc/documents.action")) return false;
    const input = response.request().postDataJSON();
    return input?.action === "save" && input.body.body.includes(text);
  });
}

async function openDocument(t, markdown, mobile = false, definition = component) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    hasTouch: mobile,
    isMobile: mobile,
  });
  t.after(() => page.close());
  const controls = await fixture(page, [{ ...collections[0], components: [definition] }]);
  controls.documents[0].body = markdown;
  await page.goto(`${origin}/_vitehub/content/en/weather`);
  return { page, controls };
}

async function openEditor(t, markdown, mobile = false, definition = component) {
  const { page, controls } = await openDocument(t, markdown, mobile, definition);
  const editor = page.locator('.tiptap[contenteditable="true"]');
  const note = editor.locator('[data-component="field-note"]');
  await editor.waitFor();
  return { page, controls, editor, note };
}

test("A shared link definition stays in Source when a component uses it twice", { timeout: 120_000 }, async (t) => {
  const markdown = '::field-note{:speaker="authors.0"}\n[Walk][trail] and [Hike][trail].\n::\n\n[trail]: /walk\n';
  const { page, controls } = await openDocument(t, markdown);
  const warning = page.getByText("Read-only here.", { exact: false });
  await warning.waitFor();
  await page.locator('.tiptap[contenteditable="false"]').waitFor();
  await page.getByRole("button", { name: "Source", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown body" });
  assert.equal(await source.inputValue(), markdown);
  assert.equal(controls.saves.length, 0);
  const edited = markdown.replace("/walk", "/coast");
  const changed = saved(page, "/coast");
  await source.fill(edited);
  await changed;
  assert.equal(controls.saves.at(-1).body, edited);
  await page.reload();
  await page.getByRole("button", { name: "Source", exact: true }).click();
  assert.equal(await source.inputValue(), edited);
});

test("Console edits rich text inside a component and keeps references and unknown blocks after reload", { timeout: 120_000 }, async (t) => {
  const { page, controls, editor, note } = await openEditor(t, body);
  await note.getByText("Morning", { exact: true }).click();
  assert.equal(controls.saves.length, 0);
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  assert.equal(await page.evaluate(() => getSelection().toString()), "Morning");
  await page.keyboard.insertText("Sunrise");
  await page.keyboard.press("ControlOrMeta+z");
  await note.getByText("Morning", { exact: true }).waitFor();
  const changed = saved(page, "Sunrise");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await note.getByText("Sunrise", { exact: true }).waitFor();
  await changed;
  assert.equal(controls.saves.at(-1).body, body.replace("Morning", "Sunrise"));
  await page.reload();
  await note.getByText("Sunrise", { exact: true }).waitFor();
  await editor.locator('[data-component="local-detail"]').getByText("this", { exact: true }).waitFor();
  await note.getByRole("button", { name: "Edit Field note props" }).click();
  await page.getByRole("textbox", { name: "Tone", exact: true }).fill("soft");
  await page.keyboard.press("Escape");
  assert.equal(await note.getByText("soft", { exact: true }).count(), 0);
  await capture(page, "component-reloaded");
  await page.getByRole("button", { name: "Source", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown body" });
  assert.equal(await source.inputValue(), body.replace("Morning", "Sunrise").replace("plain", "soft"));
});

test("Clearing and retyping a literal keeps it literal after a schema switches to a binding", async (t) => {
  const original = body.replace(':speaker="authors.0"', 'speaker="Ada"');
  const { page, controls, note } = await openEditor(t, original);
  await note.getByRole("button", { name: "Edit Field note props" }).click();
  const speaker = page.getByRole("textbox", { name: "Speaker", exact: true });
  assert.equal(await speaker.inputValue(), "Ada");
  await speaker.fill("");
  const changed = saved(page, 'speaker="Sam"');
  await page.keyboard.insertText("Sam");
  await page.keyboard.press("Escape");
  await changed;
  assert.equal(controls.saves.at(-1).body, original.replace("Ada", "Sam"));
});

test("The slash menu inserts a component on a touch screen and keeps its bound defaults", { timeout: 120_000 }, async (t) => {
  const { page, controls, editor, note } = await openEditor(t, "Start.\n", true);
  await editor.getByText("Start.").tap();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/field");
  const menu = page.getByRole("listbox", { name: "Insert block" });
  await menu.getByRole("option", { name: /Field note/ }).waitFor();
  await capture(page, "component-slash-mobile");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "hidden" });
  await note.waitFor();
  const changed = saved(page, "Watch the tide.");
  await page.keyboard.insertText("Watch the tide.");
  await note.getByText("Watch the tide.", { exact: true }).waitFor();
  await changed;
  assert.equal(controls.saves.at(-1).body, 'Start.\n\n::field-note{tone="plain" :speaker="authors.0"}\nWatch the tide.\n::\n');
  await page.reload();
  await note.getByText("Watch the tide.", { exact: true }).waitFor();
  await note.getByRole("button", { name: "Edit Field note props" }).tap();
  assert.equal(await page.getByRole("textbox", { name: "Speaker reference", exact: true }).inputValue(), "authors.0");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(page, "component-props-mobile");
  await page.keyboard.press("Escape");
  await note.getByRole("button", { name: "Field note actions" }).tap();
  const moved = saved(page, "::\n\nStart.");
  await page.getByRole("menuitem", { name: "Move up" }).tap();
  await editor.locator(":scope > :first-child").getByText("Watch the tide.", { exact: true }).waitFor();
  await moved;
  assert.equal(controls.saves.at(-1).body, '::field-note{tone="plain" :speaker="authors.0"}\nWatch the tide.\n::\n\nStart.\n');
});

test("A registered block inserts its Markdown and offers the declared prop choices", async (t) => {
  const { page, editor, note, controls } = await openEditor(t, "Start.\n", false, {
    ...component,
    template: "## Plan the walk\n\n- Pack water\n- Check the tide",
    props: { tone: { type: "string", options: ["plain", "strong"], default: "plain", description: "How the note looks." } },
  });
  await editor.getByText("Start.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/field");
  await page.getByRole("option", { name: /Field note/ }).click();
  await note.getByRole("heading", { name: "Plan the walk" }).waitFor();
  assert.equal(await note.getByRole("listitem").count(), 2);
  await note.getByRole("button", { name: "Edit Field note props" }).click();
  await page.getByText("How the note looks.").waitFor();
  await page.getByRole("combobox", { name: "Tone" }).click();
  const changed = saved(page, 'tone="strong"');
  await page.getByRole("option", { name: "strong" }).click();
  await changed;
  assert.equal(controls.saves.at(-1).body, 'Start.\n\n::field-note{tone="strong"}\n## Plan the walk\n\n- Pack water\n- Check the tide\n::\n');
  await page.reload();
  await note.getByText("Check the tide").waitFor();
  assert.equal(await note.count(), 1);
});

test("Pasting Markdown inserts one editable component and supports undo and plain text", { timeout: 120_000 }, async (t) => {
  const { page, editor, note } = await openEditor(t, "Start.\n");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const paste = async (text, shortcut = "ControlOrMeta+v") => {
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await page.keyboard.press(shortcut);
  };
  await editor.getByText("Start.").click();
  await page.keyboard.press("End");
  await paste(" Go outdoors.");
  await editor.getByText("Start. Go outdoors.", { exact: true }).waitFor();
  await page.keyboard.press("Enter");
  await paste('::field-note{tone="plain"}\n## Morning\n\n- [Map](/trail)\n\n> Bring **water**.\n::');
  await note.getByRole("heading", { name: "Morning" }).waitFor();
  assert.equal(await note.locator("li a").getAttribute("href"), "/trail");
  assert.equal(await note.locator("blockquote strong").innerText(), "water");
  await capture(page, "component-paste");
  await page.keyboard.press("ControlOrMeta+z");
  await note.waitFor({ state: "detached" });
  await editor.getByText("Start. Go outdoors.", { exact: true }).waitFor();
  await paste("## Literal", "ControlOrMeta+Shift+v");
  await editor.getByText("## Literal", { exact: true }).waitFor();
  assert.equal(await editor.getByRole("heading").count(), 0);
});

test("The plus beside a component opens the insert menu without a focused caret", async (t) => {
  const { page, note } = await openEditor(t, body);
  await note.getByText("Morning").hover();
  await page.getByRole("button", { name: "Insert block below" }).click();
  const menu = page.getByRole("listbox", { name: "Insert block" });
  await menu.getByRole("option", { name: "Heading 2", exact: false }).click();
  await page.keyboard.insertText("Next section");
  await note.locator("xpath=following-sibling::*[1]").filter({ hasText: "Next section" }).waitFor();
});

test("The image command keeps an image and its alt text inside the component after reload", { timeout: 120_000 }, async (t) => {
  const { page, controls, note } = await openEditor(t, body);
  await page.route("**/media/trail.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="48"><path d="M0 36L24 12L48 24L72 0" fill="none" stroke="green"/></svg>',
  }));
  await note.getByText("slowly", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/image");
  await page.getByRole("option", { name: /Image/ }).click();
  const dialog = page.getByRole("dialog", { name: "Insert image" });
  await dialog.getByRole("textbox", { name: /Blob path or URL/ }).fill("/media/trail.svg");
  await dialog.getByRole("textbox", { name: "Alt text" }).fill("Trail map");
  const changed = saved(page, "trail.svg");
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await changed;
  assert.equal(controls.saves.at(-1).body, body.replace("slowly**.", "slowly**.\n\n![Trail map](/media/trail.svg)"));
  await page.reload();
  const image = note.getByRole("img", { name: "Trail map" });
  await image.waitFor();
  await image.evaluate(element => element.decode());
  await capture(page, "component-image");
  await image.click();
  await dialog.getByRole("textbox", { name: /Blob path or URL/ }).fill("/media/new.svg");
  await dialog.getByRole("textbox", { name: "Alt text" }).fill("New map");
  const replaced = saved(page, "new.svg");
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await replaced;
  assert.equal(controls.saves.at(-1).body, body.replace("slowly**.", "slowly**.\n\n![New map](/media/new.svg)"));
});

test("Delete follows the component when another edit moves it while the menu is open", { timeout: 120_000 }, async (t) => {
  const { page, editor, note, controls } = await openEditor(t, body);
  await note.getByRole("button", { name: "Field note actions" }).click();
  const action = page.getByRole("menuitem", { name: "Delete", exact: true });
  await action.waitFor();
  await editor.evaluate(({ editor }) => {
    const { state } = editor;
    const paragraph = state.schema.nodes.paragraph.create(null, state.schema.text("Keep my new paragraph."));
    editor.view.dispatch(state.tr.insert(state.doc.firstChild.nodeSize, paragraph));
  });
  const added = editor.getByText("Keep my new paragraph.", { exact: true });
  await added.waitFor();
  const changed = saved(page, "Keep my new paragraph.\n\n::local-detail");
  await action.click();
  assert.equal(await added.count(), 1);
  await note.waitFor({ state: "detached" });
  await changed;
  assert.equal(controls.saves.at(-1).body, `Intro.\n\nKeep my new paragraph.\n\n${unknown}\n\nEnd.\n`);
});
