import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

export const origin = process.env.CONSOLE_TEST_URL ?? "http://127.0.0.1:3087";
export const output = process.env.CONSOLE_TEST_ARTIFACTS;
export const body =
  "July and August bring warm days and afternoon rain.\n\n## Plan your day\n\nKeep a light raincoat in your bag.\n\n- Drink water\n- Take a break\n";
export const contribution = {
  id: "content",
  label: "Content",
  description: "Edit Content documents.",
  icon: "i-lucide-file-pen-line",
  view: { kind: "document-editor", notice: "Synthetic local documents." },
};
export const collections = ["en", "es", "th"].map((name, index) => ({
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

export async function fixture(page, collectionDefinitions = collections) {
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

export async function capture(page, name, selectors = []) {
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
