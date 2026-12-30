import { FileTree as PierreTreeModel, type FileTreeOptions as PierreFileTreeOptions } from "@pierre/trees";
import { createLatestFunctions, sameContent } from "./shallow.ts";

export type FileTreeModel = PierreTreeModel;

export interface FileTreeOptions extends Omit<PierreFileTreeOptions, "paths"> {
  paths: readonly string[];
}

export interface PierreFileTreeInput {
  defaultSelectedPath?: string;
  label: string;
  model?: FileTreeModel;
  options?: Omit<PierreFileTreeOptions, "paths">;
  paths: readonly string[];
  searchLabel: string;
  selectedPath?: string;
}

/** A file tree model that the caller owns: call `cleanUp()` on it when it is no longer shown. */
export function createFileTree(options: FileTreeOptions): FileTreeModel {
  return new PierreTreeModel(options);
}

export function samePaths(paths: readonly string[], previous: readonly string[]) {
  return paths.length === previous.length && paths.every((path, index) => path === previous[index]);
}

/** Calls `onChange` with the selected paths each time they change. Returns the function that stops it. */
export function watchFileTreeSelection(
  model: FileTreeModel,
  onChange: (paths: readonly string[]) => void,
): () => void {
  let selected: readonly string[] = model.getSelectedPaths();
  return model.subscribe(() => {
    const next = model.getSelectedPaths();
    if (samePaths(next, selected)) return;
    selected = next;
    onChange(next);
  });
}

function selectedFile(model: FileTreeModel) {
  return model.getSelectedPaths().findLast((path) => model.getItem(path)?.isDirectory() === false);
}

function selectFile(model: FileTreeModel, path: string) {
  const file = model.getItem(path);
  for (const other of model.getSelectedPaths())
    if (other !== path) model.getItem(other)?.deselect();
  if (!file || file.isDirectory()) return;
  const folders = path.split("/").slice(0, -1);
  for (let depth = 1; depth <= folders.length; depth++) {
    const folder = model.getItem(folders.slice(0, depth).join("/"));
    if (folder && "expand" in folder && !folder.isExpanded()) folder.expand();
  }
  file.select();
  model.scrollToPath(path);
}

function sortAgain(model: FileTreeModel, shown: readonly string[], paths: readonly string[]) {
  const folders = new Set<string>();
  for (const path of shown) {
    let slash = path.indexOf("/");
    while (slash !== -1) {
      folders.add(path.slice(0, slash));
      slash = path.indexOf("/", slash + 1);
    }
  }
  const open: string[] = [];
  for (const path of folders) {
    const folder = model.getItem(path);
    if (folder && "isExpanded" in folder && folder.isExpanded()) open.push(path);
  }
  model.resetPaths(paths, { initialExpandedPaths: open });
  for (const path of open) {
    const folder = model.getItem(path);
    if (folder && "expand" in folder && !folder.isExpanded()) folder.expand();
  }
}

export interface PierreFileTreeView {
  /** The model to show for this input: the caller's, or one that the view owns. */
  model: (input: PierreFileTreeInput) => FileTreeModel;
  /**
   * Shows the input in the host. New paths or options with the same content change nothing, at any depth.
   * A function that answers an event or a question (`on*`, `canDrag`, `canDrop`, `canRename`, and `render` of the
   * context menu and the header) is called at its newest version and never makes a new model. A new `sort` sorts the
   * same model again and keeps its open folders. Any other new function, such as `renderRowDecoration`, makes a new
   * model, so keep those stable.
   */
  render: (host: HTMLElement | null, input: PierreFileTreeInput) => void;
  /** Moves the selection to `selectedPath` without rendering. */
  select: (input: PierreFileTreeInput) => void;
  destroy: () => void;
}

/**
 * One file tree behind a host element. `onSelect` gets the path of each file the viewer selects.
 * `adopt` sees each model the view makes before anything else does.
 */
export function createPierreFileTree(
  onSelect: (path: string) => void,
  adopt: (model: FileTreeModel) => FileTreeModel = (model) => model,
): PierreFileTreeView {
  let ownedModel: FileTreeModel | undefined;
  let mountedModel: FileTreeModel | undefined;
  let synced: { model: FileTreeModel; path: string | undefined } | undefined;
  let stopSelection: (() => void) | undefined;
  let previous: { options: PierreFileTreeInput["options"]; paths: readonly string[] } | undefined;
  let lastRender: {
    host: HTMLElement;
    label: string;
    model: FileTreeModel | undefined;
    options: PierreFileTreeInput["options"];
    searchLabel: string;
    selectedPath: string | undefined;
  } | undefined;
  const withLatestFunctions = createLatestFunctions((key) => /^(?:on[A-Z]|can[A-Z]|render$|sort$)/.test(key));
  let sort: unknown;

  const syncSelection = (model: FileTreeModel, input: PierreFileTreeInput) => {
    if (synced?.model !== model) {
      stopSelection?.();
      stopSelection = model.subscribe(() => {
        const path = selectedFile(model);
        if (path === undefined || path === synced?.path) return;
        synced = { model, path };
        onSelect(path);
      });
      synced = { model, path: input.selectedPath === undefined ? selectedFile(model) : undefined };
    }
    if (input.selectedPath === undefined || input.selectedPath === synced.path) return;
    synced.path = input.selectedPath;
    selectFile(model, input.selectedPath);
  };
  const createOwnedModel = (input: PierreFileTreeInput) => {
    const model = adopt(new PierreTreeModel({ ...previous?.options, paths: input.paths }));
    if (input.selectedPath === undefined && input.defaultSelectedPath !== undefined)
      selectFile(model, input.defaultSelectedPath);
    return model;
  };
  const current = (input: PierreFileTreeInput) => {
    if (!previous) sort = input.options?.sort;
    previous ??= { options: withLatestFunctions(input.options), paths: [...input.paths] };
    return input.model ?? (ownedModel ??= createOwnedModel(input));
  };
  const releaseMountedModel = () => {
    if (!mountedModel) return;
    if (mountedModel === ownedModel) {
      mountedModel.cleanUp();
      ownedModel = undefined;
    } else mountedModel.unmount();
    mountedModel = undefined;
  };

  return {
    destroy() {
      stopSelection?.();
      stopSelection = undefined;
      synced = undefined;
      releaseMountedModel();
      ownedModel?.cleanUp();
      ownedModel = undefined;
      previous = undefined;
      lastRender = undefined;
    },
    model: current,
    render(host, input) {
      let pathsChanged = previous && !samePaths(input.paths, previous.paths);
      if (
        host &&
        lastRender &&
        previous &&
        host === lastRender.host &&
        input.model === lastRender.model &&
        input.options === lastRender.options &&
        !pathsChanged &&
        input.selectedPath === lastRender.selectedPath &&
        input.label === lastRender.label &&
        input.searchLabel === lastRender.searchLabel
      ) {
        return;
      }
      const sameOptionsRef = lastRender !== undefined && input.options === lastRender.options;
      const options = previous && !sameOptionsRef ? withLatestFunctions(input.options) : previous?.options;
      if (previous && !input.model && !sameOptionsRef && !sameContent(previous.options, options)) {
        if (mountedModel === ownedModel) releaseMountedModel();
        else ownedModel?.cleanUp();
        previous = { options, paths: [...input.paths] };
        pathsChanged = false;
        sort = input.options?.sort;
        ownedModel = createOwnedModel(input);
      }
      const model = current(input);
      const state = previous;
      const sorted = input.model || input.options?.sort === sort;
      sort = input.options?.sort;
      if (!sorted && state) sortAgain(model, state.paths, input.paths);
      if (pathsChanged && state) {
        if (sorted) model.resetPaths(input.paths);
        state.paths = [...input.paths];
        if (synced?.model === model && input.selectedPath !== undefined) synced.path = undefined;
      }
      if (!host) {
        lastRender = undefined;
        return;
      }
      const needsMount = mountedModel !== model || lastRender?.host !== host;
      if (mountedModel !== model) releaseMountedModel();
      if (needsMount) model.render({ fileTreeContainer: host });
      mountedModel = model;
      syncSelection(model, input);
      if (needsMount || lastRender?.label !== input.label) {
        host.shadowRoot?.querySelector<HTMLElement>("[role='tree']")?.setAttribute("aria-label", input.label);
      }
      if (needsMount || lastRender?.searchLabel !== input.searchLabel) {
        host.shadowRoot
          ?.querySelector<HTMLElement>("[data-file-tree-search-input]")
          ?.setAttribute("aria-label", input.searchLabel);
      }
      lastRender = {
        host,
        label: input.label,
        model: input.model,
        options: input.options,
        searchLabel: input.searchLabel,
        selectedPath: input.selectedPath,
      };
    },
    select(input) {
      if (mountedModel) syncSelection(mountedModel, input);
    },
  };
}
