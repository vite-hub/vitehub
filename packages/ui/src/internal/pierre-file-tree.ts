import { FILE_TREE_TAG_NAME, type FileTree as PierreTreeModel, type FileTreeOptions as PierreFileTreeOptions } from "@pierre/trees";
import {
  defineComponent,
  type ExtractPublicPropTypes,
  getCurrentScope,
  h,
  markRaw,
  onBeforeUnmount,
  onScopeDispose,
  onUpdated,
  type PropType,
  shallowRef,
  toRaw,
  type VNodeRef,
  watch,
} from "vue";
import {
  createFileTree,
  createPierreFileTree,
  type FileTreeOptions,
  type PierreFileTreeInput,
  watchFileTreeSelection,
} from "./pierre-file-tree-core.ts";

export type { FileTreeOptions };
export type FileTreeModel = PierreTreeModel;

export function useFileTree(options: FileTreeOptions): FileTreeModel {
  const model = markRaw(createFileTree(options));
  if (getCurrentScope()) onScopeDispose(() => model.cleanUp());
  return model;
}

export function useFileTreeSelection(model: FileTreeModel) {
  const selectedPaths = shallowRef<readonly string[]>(model.getSelectedPaths());
  const unsubscribe = watchFileTreeSelection(model, (paths) => {
    selectedPaths.value = paths;
  });
  if (getCurrentScope()) onScopeDispose(unsubscribe);
  return selectedPaths;
}

const pierreFileTreeProps = {
  defaultSelectedPath: String,
  model: { type: Object as PropType<FileTreeModel> },
  options: { type: Object as PropType<Omit<PierreFileTreeOptions, "paths">> },
  paths: { default: () => [], type: Array as PropType<readonly string[]> },
  searchLabel: { default: "Search files", type: String },
  selectedPath: { type: String },
};
export type PierreFileTreeProps = ExtractPublicPropTypes<typeof pierreFileTreeProps>;
export type PierreFileTreeEmits = { "update:selectedPath": [path: string] };

export const PierreFileTree = defineComponent({
  name: "ViteHubPierreFileTree",
  inheritAttrs: false,
  props: pierreFileTreeProps,
  emits: { "update:selectedPath": (..._args: PierreFileTreeEmits["update:selectedPath"]) => true },
  setup(props, { attrs, emit, expose }) {
    let host: HTMLElement | null = null;
    const view = createPierreFileTree((path) => emit("update:selectedPath", path), markRaw);
    const input = (): PierreFileTreeInput => ({
      defaultSelectedPath: props.defaultSelectedPath,
      label: attrs["aria-label"] == null ? "Files" : String(attrs["aria-label"]),
      model: props.model && toRaw(props.model),
      options: toRaw(props.options),
      paths: props.paths,
      searchLabel: props.searchLabel,
      selectedPath: props.selectedPath,
    });
    const setHost = (node: Element | null) => {
      host = node instanceof HTMLElement ? node : null;
      if (host) view.render(host, input());
    };
    onUpdated(() => view.render(host, input()));
    watch(
      () => props.selectedPath,
      () => view.select(input()),
      { flush: "post" },
    );
    onBeforeUnmount(view.destroy);
    const current = () => view.model(input());
    expose({ getModel: current });
    // SAFETY: The host tag is a custom element, so Vue calls this ref with an element or null, never a component.
    return () =>
      h(FILE_TREE_TAG_NAME, {
        "data-slot": "pierre-file-tree",
        ...attrs,
        ref: setHost as VNodeRef,
        style: [
          {
            "--trees-density-override": current().getDensityFactor(),
            "--trees-item-height": `${current().getItemHeight()}px`,
          },
          attrs.style,
        ],
      });
  },
});
