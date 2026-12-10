import { describe, expect, it } from "vitest";
import { defineWorkspace } from "@vite-hub/workspace";
import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files";
import { registerWorkspace } from "@vite-hub/workspace/test";
import { workspaceDocument } from "../src/server.ts";
import { readRealtimeWorkspaceDocument } from "../src/internal/server.ts";
import { realtimeMarkdownEditor as packagedEditor } from "../dist/editor.js";
import { workspaceDocument as packagedWorkspaceDocument } from "../dist/server.js";
import { createRealtimeYDoc as packagedCreateYDoc, readRealtimeYDoc as packagedReadYDoc } from "../dist/internal/server.js";

it("opens a new collaborative document through real memory Workspace facades", async () => {
  const name = "realtime-new-memory-document";
  registerWorkspace(name, defineWorkspace({ store: { driver: "memory" }, rules: { "/**": { write: true, mediaType: "text/markdown" } } }));
  const readable = openWorkspaceFiles(name);
  const writable = openWorkspaceFiles(name, { mode: "write" });
  await expect(readRealtimeWorkspaceDocument(readable, writable, "guides/new.md")).resolves.toEqual({ baselineDigest: undefined, markdown: "" });
});

it("rejects an unregistered Workspace instead of opening an empty room", async () => {
  const name = "realtime-unregistered-workspace";
  await expect(readRealtimeWorkspaceDocument(openWorkspaceFiles(name), openWorkspaceFiles(name, { mode: "write" }), "guides/new.md"))
    .rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND", details: { name } });
});

it.each([
  ["source", workspaceDocument],
  ["packaged", packagedWorkspaceDocument],
] as const)("reports a conflict for a deleted document through the %s adapter", async (entry, createAdapter) => {
  const name = `realtime-deleted-memory-document-${entry}`;
  registerWorkspace(name, defineWorkspace({ store: { driver: "memory" }, rules: { "/**": { write: true, mediaType: "text/markdown" } } }));
  const workspace = openWorkspaceFiles(name, { mode: "write" });
  const adapter = createAdapter(name);
  const context = { authority: "memory", definition: "docs", documentId: "guides/page.md" } as const;
  await workspace.fs.writeFile(context.documentId, "# Original");
  const loaded = await adapter.load(context);
  await workspace.fs.rm(context.documentId);

  await expect(adapter.save(context, { body: "# Edited" }, {
    editors: [], ifDigest: loaded.digest, reason: "idle",
  })).rejects.toMatchObject({ code: "REALTIME_DOCUMENT_CONFLICT" });
  expect(await workspace.fs.exists(context.documentId)).toBe(false);
});

describe.each([
  ["source", workspaceDocument],
  ["packaged", packagedWorkspaceDocument],
] as const)("Workspace hook errors through the %s adapter", (entry, createAdapter) => {
  it.each(["write:before", "write:validate", "write:after"] as const)("preserves a missing auxiliary path error from %s", async (hook) => {
    const name = `realtime-hook-error-${entry}-${hook}`;
    let checkAuxiliary = false;
    registerWorkspace(name, defineWorkspace({
      store: { driver: "memory" },
      rules: { "/**": { write: true, mediaType: "text/markdown" } },
      hooks: {
        [hook]: async () => {
          if (checkAuxiliary) await openWorkspaceFiles(name).fs.stat("guides/auxiliary.md");
        },
      },
    }));
    const workspace = openWorkspaceFiles(name, { mode: "write" });
    const adapter = createAdapter(name);
    const context = { authority: "memory", definition: "docs", documentId: "guides/page.md" } as const;
    await workspace.fs.writeFile(context.documentId, "# Original");
    const loaded = await adapter.load(context);
    checkAuxiliary = true;

    await expect(adapter.save(context, { body: "# Edited" }, {
      editors: [], ifDigest: loaded.digest, reason: "idle",
    })).rejects.toMatchObject({
      code: "WORKSPACE_NOT_FOUND",
      message: "[vitehub] Workspace path does not exist: guides/auxiliary.md.",
    });
    expect(await workspace.fs.readFile(context.documentId, { encoding: "utf8" }))
      .toBe(hook === "write:after" ? "# Edited" : "# Original");
  });
});

it("opens new documents through the packaged Realtime server without duplicate models", async () => {
  for (const markdown of ["", "# Shared document\n\nA paragraph."]) {
    const document = await packagedCreateYDoc(packagedEditor, { body: markdown });
    try { expect((await packagedReadYDoc(packagedEditor, document)).body).toBe(markdown); }
    finally { document.destroy(); }
  }
});
