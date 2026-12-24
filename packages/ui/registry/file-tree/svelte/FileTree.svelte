<script lang="ts">
  import "../../core/vitehub.css";
  import "../file-tree.css";
  import { createPierreFileTree } from "@vite-hub/ui/file-tree/core";
  import type { FileTreeModel, PierreFileTreeInput } from "@vite-hub/ui/file-tree/core";
  import { untrack } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FileTreeEmits, FileTreeProps } from "../types.ts";

  let { model, options, paths = [], searchLabel = "Search files", selectedPath = $bindable(), defaultSelectedPath, onSelectedPathChange, ...rest }: SvelteProps<FileTreeProps, FileTreeEmits> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  let viewerPath = $state(untrack(() => defaultSelectedPath));
  let host = $state<HTMLElement>();
  const input = $derived<PierreFileTreeInput>({
    label: rest["aria-label"] ?? "Files",
    model,
    options,
    paths,
    searchLabel,
    selectedPath: selectedPath ?? (model && defaultSelectedPath === undefined ? undefined : viewerPath),
  });
  const view = createPierreFileTree((path) => {
    if (!model || defaultSelectedPath !== undefined) viewerPath = path;
    selectedPath = path;
    onSelectedPathChange?.(path);
  });
  const shown = $derived(view.model(input));

  $effect(() => {
    view.render(host ?? null, input);
  });
  $effect(() => view.destroy);

  export function getModel(): FileTreeModel | undefined {
    return view.model(input);
  }
</script>

<file-tree-container {...rest} data-slot="file-tree" bind:this={host} style:--trees-density-override={shown.getDensityFactor()} style:--trees-item-height={`${shown.getItemHeight()}px`}></file-tree-container>
