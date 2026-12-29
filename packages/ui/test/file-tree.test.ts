// @vitest-environment happy-dom

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { FileTree, type FileTreeModel, useFileTree } from "../src/components/file-tree.ts";
import { createPierreFileTree } from "../src/internal/pierre-file-tree-core.ts";
import { PierreFileTree } from "../src/file-tree.ts";
import { mountTest } from "./support/dom.ts";

function managedTree(options: Parameters<typeof useFileTree>[0]): FileTreeModel {
  const model = useFileTree(options);
  onTestFinished(() => model.cleanUp());
  return model;
}

type FileTreeSort = Extract<NonNullable<Parameters<typeof useFileTree>[0]["sort"]>, (...values: never[]) => unknown>;
const oldDecoration = () => ({ text: "old" });
const newDecoration = () => ({ text: "new" });

describe("FileTree", () => {
  it("applies the engine default only to an owned model without a controlled path", () => {
    const paths = ["a.ts", "b.ts"];
    const external = managedTree({ paths });
    external.getItem("a.ts")?.select();
    const cases = [
      { props: { paths, defaultSelectedPath: "b.ts" }, selected: "b.ts" },
      { props: { paths, defaultSelectedPath: "b.ts", selectedPath: "a.ts" }, selected: "a.ts" },
      { props: { model: external, defaultSelectedPath: "b.ts" }, selected: "a.ts" },
    ];
    for (const { props, selected } of cases) {
      const wrapper = mountTest(PierreFileTree, { props });
      const model: FileTreeModel = wrapper.vm.$.exposed?.getModel();
      expect(model.getSelectedPaths()).toEqual([selected]);
      expect(wrapper.get("file-tree-container").attributes("data-slot")).toBe("pierre-file-tree");
      wrapper.unmount();
    }
  });

  it("keeps the replacement model's selection when only model is bound", async () => {
    const paths = ["a.ts", "b.ts"];
    const model = managedTree({ paths });
    const replacement = managedTree({ paths });
    replacement.getItem("a.ts")?.select();
    const wrapper = mountTest(FileTree, { props: { model } });

    model.getItem("b.ts")?.select();
    await vi.waitFor(() => expect(wrapper.emitted("update:selectedPath")).toEqual([["b.ts"]]));

    await wrapper.setProps({ model: replacement });
    expect(replacement.getSelectedPaths()).toEqual(["a.ts"]);
    expect(wrapper.emitted("update:selectedPath")).toEqual([["b.ts"]]);
  });

  it("names the tree and its search input, and keeps the names when Pierre re-renders", async () => {
    const model = managedTree({ paths: ["src/index.ts", "README.md"], search: true });
    const wrapper = mountTest(FileTree, { attrs: { "aria-label": "Skill files" }, props: { model } });
    const shadowRoot = wrapper.get("file-tree-container").element.shadowRoot;
    const input = shadowRoot?.querySelector<HTMLInputElement>("[data-file-tree-search-input]");

    expect(shadowRoot?.querySelector("[role='tree']")?.getAttribute("aria-label")).toBe("Skill files");
    expect(input?.getAttribute("aria-label")).toBe("Search files");

    model.openSearch("index");
    await vi.waitFor(() => expect(input?.value).toBe("index"));
    model.closeSearch();
    await vi.waitFor(() => expect(input?.value).toBe(""));

    expect(shadowRoot?.querySelector("[data-file-tree-search-input]")).toBe(input);
    expect(input?.getAttribute("aria-label")).toBe("Search files");
  });

  it("keeps a custom search label through Pierre updates and model replacement", async () => {
    const model = managedTree({ paths: ["src/index.ts"], search: true });
    const replacement = managedTree({ paths: ["README.md"], search: true });
    const wrapper = mountTest(FileTree, { props: { model, searchLabel: "Buscar archivos" } });
    const getInput = () => wrapper.get("file-tree-container").element.shadowRoot
      ?.querySelector<HTMLInputElement>("[data-file-tree-search-input]");

    const input = getInput();
    expect(input?.getAttribute("aria-label")).toBe("Buscar archivos");

    model.openSearch("index");
    await vi.waitFor(() => expect(input?.value).toBe("index"));
    model.closeSearch();
    await vi.waitFor(() => expect(input?.value).toBe(""));
    expect(getInput()).toBe(input);
    expect(input?.getAttribute("aria-label")).toBe("Buscar archivos");

    await wrapper.setProps({ searchLabel: "Rechercher des fichiers" });
    expect(getInput()?.getAttribute("aria-label")).toBe("Rechercher des fichiers");

    await wrapper.setProps({ model: replacement });
    const replacementInput = getInput();
    expect(replacementInput).not.toBe(input);
    expect(replacementInput?.getAttribute("aria-label")).toBe("Rechercher des fichiers");
    replacement.openSearch("readme");
    await vi.waitFor(() => expect(replacementInput?.value).toBe("readme"));
    replacement.closeSearch();
    await vi.waitFor(() => expect(replacementInput?.value).toBe(""));
    expect(getInput()?.getAttribute("aria-label")).toBe("Rechercher des fichiers");

    await wrapper.setProps({ searchLabel: undefined });
    expect(getInput()?.getAttribute("aria-label")).toBe("Search files");
  });

  it("keeps a custom search label when options replace the owned model", async () => {
    const wrapper = mountTest(FileTree, {
      props: { paths: ["src/index.ts"], options: { search: true }, searchLabel: "Search workspace files" },
    });
    const getInput = () => wrapper.get("file-tree-container").element.shadowRoot
      ?.querySelector<HTMLInputElement>("[data-file-tree-search-input]");

    const input = getInput();
    expect(input?.getAttribute("aria-label")).toBe("Search workspace files");
    await wrapper.setProps({ options: { search: true, initialExpansion: "open" } });
    expect(getInput()).not.toBe(input);
    expect(getInput()?.getAttribute("aria-label")).toBe("Search workspace files");
  });

  it("keeps the model and calls the newest handlers when the options are new objects with the same content", async () => {
    const calls: string[] = [];
    const optionsOf = (turn: number) => ({
      composition: { contextMenu: { enabled: true, onOpen: () => calls.push(`open ${turn}`) } },
      initialExpandedPaths: ["src"],
      onSelectionChange: () => calls.push(`select ${turn}`),
    });
    const wrapper = mountTest(FileTree, { props: { paths: ["src/index.ts", "README.md"], options: optionsOf(0) } });
    const model: FileTreeModel = wrapper.vm.$.exposed?.getModel();
    const cleanUp = vi.spyOn(model, "cleanUp");

    for (let turn = 1; turn <= 10; turn++) await wrapper.setProps({ options: optionsOf(turn) });
    expect(wrapper.vm.$.exposed?.getModel()).toBe(model);
    expect(cleanUp).not.toHaveBeenCalled();
    model.getItem("README.md")?.select();
    expect(calls).toEqual(["select 10"]);

    await wrapper.setProps({ options: { ...optionsOf(11), initialExpandedPaths: [] } });
    expect(wrapper.vm.$.exposed?.getModel()).not.toBe(model);
    expect(cleanUp).toHaveBeenCalledOnce();
  });

  it("sorts again and draws the new decoration when those functions change", async () => {
    const ascending: FileTreeSort = (left, right) => left.basename.localeCompare(right.basename);
    const descending: FileTreeSort = (left, right) => right.basename.localeCompare(left.basename);
    const optionsOf = (sort: FileTreeSort, text: string) => ({
      initialExpansion: "closed" as const,
      renderRowDecoration: text === "old" ? oldDecoration : newDecoration,
      sort,
    });
    const paths = ["a.ts", "b.ts", "lib/c.ts", "lib/d.ts"];
    const wrapper = mountTest(FileTree, { attachTo: document.body, props: { paths, options: optionsOf(ascending, "old") } });
    const model = (): FileTreeModel => wrapper.vm.$.exposed?.getModel();
    const shown = () => model().getVisibleRows(0, 10).map((row) => row.path);
    const first = model();
    const lib = first.getItem("lib/");
    if (lib && "expand" in lib) lib.expand();
    first.getItem("b.ts")?.select();
    expect(shown()).toEqual(["a.ts", "b.ts", "lib/", "lib/c.ts", "lib/d.ts"]);
    expect(wrapper.element.shadowRoot?.textContent).toContain("old");

    await wrapper.setProps({ options: optionsOf(descending, "old") });
    expect(shown()).toEqual(["lib/", "lib/d.ts", "lib/c.ts", "b.ts", "a.ts"]);
    expect(model()).toBe(first);
    expect(model().getSelectedPaths()).toEqual(["b.ts"]);

    await wrapper.setProps({ options: optionsOf(descending, "new") });
    await vi.waitFor(() => expect(wrapper.element.shadowRoot?.textContent).toContain("new"));
    expect(wrapper.element.shadowRoot?.textContent).not.toContain("old");
    expect(shown().slice(-2)).toEqual(["b.ts", "a.ts"]);
  });

  it("selects the file of selectedPath, opens its folders, and reports the viewer's selection", async () => {
    const wrapper = mountTest(FileTree, {
      props: {
        options: { initialExpansion: "closed" },
        paths: ["src/chat/Message.vue", "src/index.ts", "README.md"],
        selectedPath: "src/chat/Message.vue",
      },
    });
    const model: FileTreeModel = wrapper.vm.$.exposed?.getModel();
    const expanded = (path: string) => {
      const folder = model.getItem(path);
      return folder && "isExpanded" in folder ? folder.isExpanded() : undefined;
    };

    expect(model.getSelectedPaths()).toEqual(["src/chat/Message.vue"]);
    expect([expanded("src"), expanded("src/chat")]).toEqual([true, true]);

    await wrapper.setProps({ selectedPath: "README.md" });
    expect(model.getSelectedPaths()).toEqual(["README.md"]);
    expect(wrapper.emitted("update:selectedPath")).toBeUndefined();

    model.getItem("README.md")?.deselect();
    model.getItem("src")?.select();
    model.getItem("src/index.ts")?.select();
    await vi.waitFor(() => expect(wrapper.emitted("update:selectedPath")).toEqual([["src/index.ts"]]));
    await wrapper.setProps({ selectedPath: "src/index.ts" });
    expect(model.getSelectedPaths()).toEqual(["src/", "src/index.ts"]);

    await wrapper.setProps({ selectedPath: "deleted.ts" });
    expect(model.getSelectedPaths()).toEqual([]);

    await wrapper.setProps({ paths: ["deleted.ts", "README.md"] });
    expect(model.getSelectedPaths()).toEqual(["deleted.ts"]);
  });

  it("checks paths once without listing array keys when the selection changes", () => {
    const view = createPierreFileTree(() => {});
    onTestFinished(() => view.destroy());
    const host = document.createElement("file-tree-container");
    const keys = vi.fn(Reflect.ownKeys);
    const first = vi.fn(() => "a.ts");
    const paths = new Proxy<string[]>(["a.ts", "b.ts"], {
      ownKeys: keys,
      get: (target, key, receiver) => key === "0" ? first() : Reflect.get(target, key, receiver),
    });
    const input = { paths, label: "Files", searchLabel: "Search", selectedPath: "a.ts" };
    view.render(host, input);
    keys.mockClear();
    first.mockClear();
    view.render(host, { ...input, selectedPath: "b.ts" });
    expect(keys).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledOnce();
    expect(view.model(input).getSelectedPaths()).toEqual(["b.ts"]);
  });

  it("syncs appended and replaced paths without remounting", () => {
    const view = createPierreFileTree(() => {});
    onTestFinished(() => view.destroy());
    const host = document.createElement("file-tree-container");
    const paths = ["a.ts"];
    const input = { paths, label: "Files", searchLabel: "Search" };
    view.render(host, input);
    const model = view.model(input);
    const render = vi.spyOn(model, "render");
    paths.push("b.ts");
    view.render(host, input);
    expect(model.getItem("b.ts")).toBeTruthy();
    paths[1] = "c.ts";
    view.render(host, input);
    expect(model.getItem("c.ts")).toBeTruthy();
    expect(model.getItem("b.ts")).toBeFalsy();
    expect(render).not.toHaveBeenCalled();
  });

  it("short-circuits redundant model.render calls when inputs are unchanged", async () => {
    const paths = ["src/a.ts", "src/b.ts"];
    const options = { initialExpansion: "open" as const };
    const wrapper = mountTest(FileTree, { props: { options, paths } });
    const model: FileTreeModel = wrapper.vm.$.exposed?.getModel();
    const renderSpy = vi.spyOn(model, "render");

    for (let i = 0; i < 10; i++) {
      wrapper.vm.$forceUpdate();
      await wrapper.vm.$nextTick();
    }
    expect(renderSpy).not.toHaveBeenCalled();
  });
});
