// @vitest-environment happy-dom

import { nextTick, reactive, toRaw } from "vue";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mountTest } from "./support/dom.ts";

interface TreeModelStub {
  cleanUp: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  resetPaths: ReturnType<typeof vi.fn>;
  unmount: ReturnType<typeof vi.fn>;
}

interface DiffModelStub {
  cleanUp: ReturnType<typeof vi.fn>;
  options?: unknown;
  render: ReturnType<typeof vi.fn>;
  setOptions: ReturnType<typeof vi.fn>;
  setSelectedLines: ReturnType<typeof vi.fn>;
}

interface CodeViewModelStub {
  cleanUp: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  scrollTo: ReturnType<typeof vi.fn>;
  setItems: ReturnType<typeof vi.fn>;
  setOptions: ReturnType<typeof vi.fn>;
  setSelectedLines: ReturnType<typeof vi.fn>;
  setup: ReturnType<typeof vi.fn>;
}

const treeState = vi.hoisted(() => ({ instances: [] as TreeModelStub[] }));
const codeViewState = vi.hoisted<{ instances: CodeViewModelStub[] }>(() => ({ instances: [] }));
const diffState = vi.hoisted(() => {
  const files: DiffModelStub[] = [];
  const diffs: DiffModelStub[] = [];
  const unresolvedFiles: DiffModelStub[] = [];
  const createStub = (bucket: DiffModelStub[], key: "file" | "fileDiff") => class {
    host?: HTMLElement;
    cleanUp = vi.fn(() => this.host?.replaceChildren());
    render = vi.fn((payload: Record<string, unknown>) => {
      const container = payload.fileContainer as HTMLElement;
      this.host = container;
      container.textContent = (payload[key] as { name: string }).name;
    });
    options?: unknown;
    setOptions = vi.fn((options: unknown) => {
      this.options = options;
    });
    setSelectedLines = vi.fn();

    constructor(options?: unknown) {
      this.options = options;
      bucket.push(this);
    }
  };
  return { files, diffs, unresolvedFiles, createStub };
});

vi.mock("@pierre/trees", () => ({
  FILE_TREE_TAG_NAME: "div",
  FileTree: class {
    cleanUp = vi.fn();
    getDensityFactor = vi.fn(() => 1);
    getItemHeight = vi.fn(() => 24);
    getSelectedPaths = vi.fn(() => []);
    render = vi.fn();
    resetPaths = vi.fn();
    subscribe = vi.fn(() => vi.fn());
    unmount = vi.fn();

    constructor() {
      treeState.instances.push(this);
    }
  },
}));

vi.mock("@pierre/diffs", async (importOriginal) => ({
  areOptionsEqual: (await importOriginal<typeof import("@pierre/diffs")>()).areOptionsEqual,
  CodeView: class {
    options: unknown;
    cleanUp = vi.fn();
    render = vi.fn();
    scrollTo = vi.fn();
    setItems = vi.fn();
    setOptions = vi.fn((options: unknown) => {
      this.options = options;
    });
    setSelectedLines = vi.fn();
    setup = vi.fn();

    constructor(options?: unknown) {
      this.options = options;
      codeViewState.instances.push(this);
    }
  },
  DIFFS_TAG_NAME: "div",
  File: diffState.createStub(diffState.files, "file"),
  FileDiff: diffState.createStub(diffState.diffs, "fileDiff"),
  UnresolvedFile: diffState.createStub(diffState.unresolvedFiles, "file"),
  getSingularPatch: (patch: string) => ({ isPartial: true, name: patch }),
  parseDiffFromFile: vi.fn(
    (oldFile: { name?: string } | null, newFile: { name?: string } | null) => ({
      isPartial: false,
      name: `${oldFile?.name ?? "missing"}->${newFile?.name ?? "missing"}`,
    }),
  ),
}));

import {
  type CodeViewItem,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type FileDiffOptions,
  type LineAnnotation,
  parseDiffFromFile,
} from "@pierre/diffs";
import { FileTree as PierreFileTree } from "@pierre/trees";
import { FileTree } from "../src/components/file-tree.ts";
import { createPierreCodeView } from "../src/internal/pierre-code-view-core.ts";
import {
  PierreCodeView,
  PierreDiff,
  PierreFile,
  PierreUnresolvedFile,
} from "../src/internal/pierre-code-view.ts";

async function flushRender(): Promise<void> {
  await nextTick();
  await Promise.resolve();
}

beforeEach(() => {
  treeState.instances.length = 0;
  codeViewState.instances.length = 0;
  diffState.files.length = 0;
  diffState.diffs.length = 0;
  diffState.unresolvedFiles.length = 0;
  vi.mocked(parseDiffFromFile).mockClear();
});

describe("Pierre lifecycle adapters", () => {
  it("disables Pierre's pointer-only diff interactions", async () => {
    const unsafeOptions: FileDiffOptions<unknown, unknown> = { enableLineSelection: true, expandUnchanged: false };
    mountTest(PierreDiff, { props: { options: unsafeOptions, patch: "first.patch" } });
    await flushRender();

    expect(diffState.diffs[0]!.setOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        enableLineSelection: false,
        expandUnchanged: false,
        hunkSeparators: "metadata",
      }),
    );
  });

  it("disables Pierre's pointer-only interactions in every code view", async () => {
    const file = { contents: "const ready = true", name: "ready.ts" };
    mountTest(PierreFile, { props: { file, options: { enableLineSelection: true } } });
    mountTest(PierreUnresolvedFile, { props: { file, options: { enableLineSelection: true } } });
    mountTest(PierreCodeView, {
      props: {
        items: [{ file, id: "ready", type: "file" }],
        options: { enableLineSelection: true },
      },
    });
    await flushRender();

    expect(diffState.files[0]!.setOptions).toHaveBeenCalledWith(
      expect.objectContaining({ enableLineSelection: false }),
    );
    expect(diffState.unresolvedFiles[0]!.setOptions).toHaveBeenCalledWith(
      expect.objectContaining({ enableLineSelection: false }),
    );
    expect(codeViewState.instances[0]!.setOptions).toHaveBeenCalledWith(
      expect.objectContaining({ enableLineSelection: false }),
    );
  });

  it("unmounts external FileTree models and cleans up component-owned replacements", async () => {
    new PierreFileTree({ paths: ["first.ts"] });
    const first = treeState.instances[0]!;
    new PierreFileTree({ paths: ["second.ts"] });
    const second = treeState.instances[1]!;
    const wrapper = mountTest(FileTree, { props: { model: first as never } });

    expect(first.render).toHaveBeenCalledOnce();
    await wrapper.setProps({ model: second as never });
    expect(first.unmount).toHaveBeenCalledOnce();
    expect(first.cleanUp).not.toHaveBeenCalled();
    expect(second.render).toHaveBeenCalled();

    await wrapper.setProps({ model: undefined, paths: ["owned.ts"] });
    const owned = treeState.instances.at(-1)!;
    expect(second.unmount).toHaveBeenCalledOnce();
    expect(owned.render).toHaveBeenCalled();

    await wrapper.setProps({ model: first as never });
    expect(owned.cleanUp).toHaveBeenCalledOnce();
    expect(first.render).toHaveBeenCalled();

    wrapper.unmount();
    expect(first.unmount).toHaveBeenCalledTimes(2);
    expect(first.cleanUp).not.toHaveBeenCalled();
  });

  it("cleans up the active component-owned FileTree model on teardown", () => {
    const wrapper = mountTest(FileTree, { props: { paths: ["owned.ts"] } });
    const owned = treeState.instances[0]!;

    wrapper.unmount();

    expect(owned.cleanUp).toHaveBeenCalledOnce();
    expect(owned.unmount).not.toHaveBeenCalled();
  });

  it("clears an empty diff and creates a valid instance for later input", async () => {
    const wrapper = mountTest(PierreDiff, { props: { patch: "first.patch" } });
    await flushRender();

    const first = diffState.diffs[0]!;
    expect(wrapper.text()).toBe("first.patch");
    await wrapper.setProps({ patch: undefined });
    await flushRender();
    expect(first.cleanUp).toHaveBeenCalledOnce();
    expect(wrapper.text()).toBe("");

    await wrapper.setProps({ patch: "second.patch" });
    await flushRender();
    const second = diffState.diffs[1]!;
    expect(second).toBeDefined();
    expect(second.render).toHaveBeenCalled();
    expect(wrapper.text()).toBe("second.patch");

    wrapper.unmount();
    expect(second.cleanUp).toHaveBeenCalledOnce();
  });

  it("renders file-content comparisons and forwards controlled selection", async () => {
    const selectedLines = { end: 2, start: 1 };
    const wrapper = mountTest(PierreDiff, {
      props: {
        newFile: { contents: "new", name: "new.ts" },
        oldFile: null,
        selectedLines,
      },
    });
    await flushRender();

    const instance = diffState.diffs[0]!;
    expect(wrapper.text()).toBe("missing->new.ts");
    expect(instance.setOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ controlledSelection: true, expandUnchanged: true }),
    );
    expect(instance.setSelectedLines).toHaveBeenLastCalledWith(selectedLines);

    wrapper.unmount();
    expect(instance.cleanUp).toHaveBeenCalledOnce();
  });

  it("reparses reactive file contents and parse options", async () => {
    const newFile = reactive({ contents: "new", name: "status.ts" });
    const options = reactive({ parseDiffOptions: { context: 3 } });
    mountTest(PierreDiff, { props: { newFile, oldFile: null, options } });
    await flushRender();

    expect(parseDiffFromFile).toHaveBeenCalledOnce();
    newFile.contents = "newer";
    await flushRender();
    expect(parseDiffFromFile).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({ contents: "newer" }),
      expect.objectContaining({ context: 3 }),
    );

    options.parseDiffOptions.context = 9;
    await flushRender();
    expect(parseDiffFromFile).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({ contents: "newer" }),
      expect.objectContaining({ context: 9 }),
    );
  });

  it("owns File and UnresolvedFile lifecycles", async () => {
    const file = reactive({ contents: "const ready = true", name: "ready.ts" });
    const unresolvedFile = reactive({ contents: "<<<<<<< current", name: "conflict.ts" });
    const fileWrapper = mountTest(PierreFile, {
      props: { file },
    });
    const unresolvedWrapper = mountTest(PierreUnresolvedFile, {
      props: { file: unresolvedFile },
    });
    await flushRender();

    expect(fileWrapper.text()).toBe("ready.ts");
    expect(unresolvedWrapper.text()).toBe("conflict.ts");
    const firstUnresolved = diffState.unresolvedFiles[0]!;
    file.name = "updated.ts";
    unresolvedFile.name = "resolved.ts";
    await flushRender();
    expect(fileWrapper.text()).toBe("updated.ts");
    expect(unresolvedWrapper.text()).toBe("resolved.ts");
    expect(firstUnresolved.cleanUp).toHaveBeenCalledOnce();
    const secondUnresolved = diffState.unresolvedFiles[1]!;
    fileWrapper.unmount();
    unresolvedWrapper.unmount();
    expect(diffState.files[0]!.cleanUp).toHaveBeenCalledOnce();
    expect(secondUnresolved.cleanUp).toHaveBeenCalledOnce();
  });

  it("clears annotations when their props are removed", async () => {
    const diffAnnotations = [
      { lineNumber: 1, metadata: null, side: "additions" },
    ] satisfies DiffLineAnnotation<unknown>[];
    const fileAnnotations = [
      { lineNumber: 1, metadata: null },
    ] satisfies LineAnnotation<unknown>[];
    const diffWrapper = mountTest(PierreDiff, {
      props: { patch: "change.ts", lineAnnotations: diffAnnotations },
    });
    const fileWrapper = mountTest(PierreFile, {
      props: {
        file: { contents: "const ready = true", name: "ready.ts" },
        lineAnnotations: fileAnnotations,
      },
    });
    const unresolvedWrapper = mountTest(PierreUnresolvedFile, {
      props: {
        file: { contents: "<<<<<<< current", name: "conflict.ts" },
        lineAnnotations: diffAnnotations,
      },
    });
    await flushRender();

    await Promise.all([
      diffWrapper.setProps({ lineAnnotations: undefined }),
      fileWrapper.setProps({ lineAnnotations: undefined }),
      unresolvedWrapper.setProps({ lineAnnotations: undefined }),
    ]);
    await flushRender();

    expect(diffState.diffs[0]!.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ lineAnnotations: [] }),
    );
    expect(diffState.files[0]!.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ lineAnnotations: [] }),
    );
    expect(diffState.unresolvedFiles[0]!.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ lineAnnotations: [] }),
    );
  });

  it("sets up and cleans the virtualized CodeView model", async () => {
    const items = [{ file: { contents: "ok", name: "status.ts" }, id: "status", type: "file" }] as const;
    const wrapper = mountTest(PierreCodeView, { props: { items, selectedLines: null } });
    await flushRender();

    const instance = codeViewState.instances[0]!;
    expect(instance.setup).toHaveBeenCalledOnce();
    expect(instance.setOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ controlledSelection: true }),
    );
    expect(instance.setItems).toHaveBeenLastCalledWith(items);
    expect(instance.render).toHaveBeenLastCalledWith(true);

    wrapper.unmount();
    expect(instance.cleanUp).toHaveBeenCalledOnce();
  });

  it("scrolls the virtualized CodeView to each new selection", async () => {
    const items = [{ file: { contents: "ok", name: "status.ts" }, id: "status", type: "file" }] as const;
    const range = { end: 9, start: 6 };
    const wrapper = mountTest(PierreCodeView, {
      props: { items, scrollToSelectedLines: true, selectedLines: { id: "status", range } },
    });
    await flushRender();

    const instance = codeViewState.instances.at(-1)!;
    expect(instance.scrollTo).toHaveBeenCalledExactlyOnceWith({ align: "center", id: "status", range, type: "range" });

    await wrapper.setProps({ selectedLines: { id: "status", range: { ...range } } });
    await flushRender();
    expect(instance.scrollTo).toHaveBeenCalledOnce();

    await wrapper.setProps({ selectedLines: { id: "status", range: { end: 2, start: 2 } } });
    await flushRender();
    expect(instance.scrollTo).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["PierreFile", () => diffState.files[0]!, () => mountTest(PierreFile, { props: { file: { contents: "const a = 1", name: "a.ts" }, selectedLines: { end: 1, start: 1 } } })],
    ["PierreUnresolvedFile", () => diffState.unresolvedFiles[0]!, () => mountTest(PierreUnresolvedFile, { props: { file: { contents: "<<<<<<< current", name: "a.ts" }, selectedLines: { end: 1, start: 1 } } })],
    ["PierreDiff", () => diffState.diffs[0]!, () => mountTest(PierreDiff, { props: { patch: "a.patch", selectedLines: { end: 1, start: 1 } } })],
  ] as const)("%s lets Pierre skip a render when only the selection changes", async (_name, instance, mountView) => {
    const wrapper = mountView();
    await flushRender();
    const first = instance().render.mock.lastCall![0];

    await wrapper.setProps({ selectedLines: { end: 3, start: 2 } });
    await flushRender();
    const second = instance().render.mock.lastCall![0];
    expect(second.forceRender).toBe(false);
    expect(second.lineAnnotations).toBe(first.lineAnnotations);
    expect(second.file ?? second.fileDiff).toBe(first.file ?? first.fileDiff);
    expect(instance().setSelectedLines).toHaveBeenLastCalledWith({ end: 3, start: 2 });

    await wrapper.setProps({ options: { disableFileHeader: true } });
    await flushRender();
    expect(instance().render.mock.lastCall![0].forceRender).toBe(true);
  });

  it("invalidates in-place diff and annotation changes without copying the diff", async () => {
    const fileDiff = reactive({ hunks: [], isPartial: true, name: "a.ts" });
    const lineAnnotations = reactive<DiffLineAnnotation<unknown>[]>([]);
    mountTest(PierreDiff, { props: { fileDiff: fileDiff as unknown as FileDiffMetadata, lineAnnotations } });
    await flushRender();
    const render = diffState.diffs[0]!.render;
    const first = render.mock.lastCall![0];

    lineAnnotations.push({ lineNumber: 1, metadata: null, side: "additions" });
    await flushRender();
    const second = render.mock.lastCall![0];
    expect(second.lineAnnotations).not.toBe(first.lineAnnotations);
    expect(second.lineAnnotations).toEqual([{ lineNumber: 1, metadata: null, side: "additions" }]);

    fileDiff.name = "b.ts";
    await flushRender();
    const third = render.mock.lastCall![0];
    expect(third.forceRender).toBe(true);
    expect(third.fileDiff).toBe(toRaw(fileDiff));
    expect(third.fileDiff).toMatchObject({ name: "b.ts" });
  });

  it("forwards in-place option and versioned CodeView item updates", async () => {
    const options = reactive<FileDiffOptions<unknown, unknown>>({ diffStyle: "split" });
    const codeViewFile = reactive({ contents: "before", name: "status.ts" });
    const items = reactive<CodeViewItem<unknown>[]>([
      { file: codeViewFile, id: "status", type: "file", version: 1 },
    ]);
    mountTest(PierreDiff, { props: { options, patch: "change.ts" } });
    mountTest(PierreCodeView, { props: { items } });
    await flushRender();

    options.diffStyle = "unified";
    codeViewFile.contents = "after";
    await flushRender();

    expect(codeViewState.instances[0]!.setItems).toHaveBeenCalledOnce();

    items[0]!.version = 2;
    await flushRender();

    expect(diffState.diffs[0]!.setOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ diffStyle: "unified" }),
    );
    expect(codeViewState.instances[0]!.setItems).toHaveBeenCalledTimes(2);
  });

  it("detects in-place item array mutations while skipping unchanged references and identical copies", () => {
    const host = document.createElement("div");
    const view = createPierreCodeView();
    onTestFinished(() => view.destroy());
    const itemA: CodeViewItem<unknown> = { file: { contents: "a", name: "a.ts" }, id: "a", type: "file", version: 1 };
    const items: CodeViewItem<unknown>[] = [itemA];

    view.render(host, { items, selectedLines: null });
    const instance = codeViewState.instances.at(-1)!;
    expect(instance.setItems).toHaveBeenCalledTimes(1);

    view.render(host, { items, selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(1);

    view.render(host, { items: [{ ...itemA }], selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(1);

    itemA.version = 2;
    view.render(host, { items, selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(2);

    items.push({ file: { contents: "b", name: "b.ts" }, id: "b", type: "file", version: 1 });
    view.render(host, { items, selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(3);

    const frozen = Object.freeze([Object.freeze({ ...itemA })]);
    view.render(host, { items: frozen, selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(4);
    view.render(host, { items: frozen, selectedLines: null });
    expect(instance.setItems).toHaveBeenCalledTimes(4);
  });
});
