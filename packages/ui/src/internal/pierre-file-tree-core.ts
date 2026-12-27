import { FileTree as PierreTreeModel, type FileTreeOptions as PierreFileTreeOptions } from "@pierre/trees";
import { createLatestFunctions, sameContent, sameShallow } from "./shallow.ts";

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

/** Calls `onChange` with the selected paths each time they change. Returns the function that stops it. */
export function watchFileTreeSelection(
  model: FileTreeModel,
  onChange: (paths: readonly string[]) => void,
): () => void {
  let selected: readonly string[] = model.getSelectedPaths();
  return model.subscribe(() => {
    const next = model.getSelectedPaths();
    if (next.length === selected.length && next.every((path, index) => path === selected[index]))
      return;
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
  const folders = new Set(
    shown.flatMap((path) => {
      const parts = path.split("/").slice(0, -1);
      return parts.map((_, depth) => parts.slice(0, depth + 1).join("/"));
    }),
  );
  const folderAt = (path: string) => {
    const folder = model.getItem(path);
    return folder && "expand" in folder ? folder : undefined;
  };
  const open = [...folders].filter((path) => folderAt(path)?.isExpanded());
  model.resetPaths(paths, { initialExpandedPaths: [] });
  for (const path of open) folderAt(path)?.expand();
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
    },
    model: current,
    render(host, input) {
      const options = previous && withLatestFunctions(input.options);
      if (previous && !input.model && !sameContent(previous.options, options)) {
        if (mountedModel === ownedModel) releaseMountedModel();
        else ownedModel?.cleanUp();
        previous = { options, paths: [...input.paths] };
        sort = input.options?.sort;
        ownedModel = createOwnedModel(input);
      }
      const model = current(input);
      const sorted = input.model || input.options?.sort === sort;
      sort = input.options?.sort;
      if (!sorted) sortAgain(model, previous!.paths, input.paths);
      if (!sameShallow(previous!.paths, input.paths)) {
        if (sorted) model.resetPaths(input.paths);
        previous!.paths = [...input.paths];
        if (synced?.model === model && input.selectedPath !== undefined) synced.path = undefined;
      }
      if (!host) return;
      if (mountedModel !== model) releaseMountedModel();
      model.render({ fileTreeContainer: host });
      mountedModel = model;
      syncSelection(model, input);
      host.shadowRoot?.querySelector<HTMLElement>("[role='tree']")?.setAttribute("aria-label", input.label);
      host.shadowRoot
        ?.querySelector<HTMLElement>("[data-file-tree-search-input]")
        ?.setAttribute("aria-label", input.searchLabel);
    },
    select(input) {
      if (mountedModel) syncSelection(mountedModel, input);
    },
  };
}
