<script lang="ts">
  import "../../core/vitehub.css";
  import "../editor-preview.css";
  import PencilLine from "@lucide/svelte/icons/pencil-line";
  import ScanEye from "@lucide/svelte/icons/scan-eye";
  import type { Editor } from "@tiptap/core";
  import { untrack } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { BrowserFrame } from "../../browser-frame/svelte/index.ts";
  import { MarkdownEditor } from "../../markdown-editor/svelte/index.ts";
  import type { MarkdownEditorError, MarkdownEditorProps } from "../../markdown-editor/svelte/index.ts";
  import { createEditorPreview } from "../core.ts";
  import type { EditorPreviewEdit, EditorPreviewPlace } from "../core.ts";
  import type { EditorPreviewModelEmits, EditorPreviewOptions, EditorPreviewRender, EditorPreviewSlotsOf } from "../types.ts";
  import EditorConnect from "./EditorConnect.svelte";

  let {
    value = $bindable(),
    defaultValue,
    hoveredPath = $bindable(),
    defaultHoveredPath,
    activePath = $bindable(),
    defaultActivePath,
    url,
    viewport = $bindable(),
    defaultViewport,
    rulers = $bindable(),
    defaultRulers,
    windowUrl,
    editorLabel = "Editor",
    previewLabel = "Preview",
    editLabel = "Edit",
    revealLabel = "Show in preview",
    accept,
    components,
    extensions,
    field,
    upload,
    onValueChange,
    onHoveredPathChange,
    onActivePathChange,
    onViewportChange,
    onRulersChange,
    onError,
    editor: editorSlot,
    status,
    preview: previewSlot,
    children: body,
  }: SvelteProps<
    EditorPreviewOptions & Pick<MarkdownEditorProps, "accept" | "components" | "extensions" | "field" | "upload">,
    EditorPreviewModelEmits & { error: [event: MarkdownEditorError] },
    EditorPreviewSlotsOf<Editor>
  > = $props();

  untrack(() => {
    if (hoveredPath === undefined) hoveredPath = defaultHoveredPath;
    if (activePath === undefined) activePath = defaultActivePath;
  });
  let local = $state(untrack(() => value ?? defaultValue ?? ""));
  const shownValue = $derived(value ?? local);
  let editor = $state.raw<Editor>();
  let editorPane = $state<HTMLDivElement>();
  let previewPane = $state<HTMLElement>();
  let edit = $state.raw<EditorPreviewEdit>();
  let revealAt = $state.raw<EditorPreviewPlace>();
  const render: EditorPreviewRender = $derived({ value: shownValue, hoveredPath, activePath });

  function update(next: string) {
    local = next;
    value = next;
    onValueChange?.(next);
  }

  function connect(next: Editor) {
    editor = next;
  }

  const preview = createEditorPreview({
    editor: () => editor,
    disconnectEditor: (current) => {
      if (editor === current) editor = undefined;
    },
    editorPane: () => editorPane,
    previewPane: () => previewPane,
    hoveredPath: () => hoveredPath,
    activePath: () => activePath,
    setHoveredPath: (path) => {
      hoveredPath = path;
      onHoveredPathChange?.(path);
    },
    setActivePath: (path) => {
      activePath = path;
      onActivePathChange?.(path);
    },
    setEdit: next => (edit = next),
    setReveal: next => (revealAt = next),
  });

  export function revealInPreview(path: string) {
    preview.revealInPreview(path);
  }

  export function focusInEditor(path: string) {
    preview.focusInEditor(path);
  }

  $effect(() => {
    if (editorPane && previewPane) return untrack(() => preview.connect());
  });
  $effect(() => {
    const current = editor;
    return current ? untrack(() => preview.connectEditor(current)) : undefined;
  });
  $effect(() => {
    void [editor, hoveredPath];
    untrack(() => preview.hoveredChanged());
  });
  $effect(() => {
    void [editor, editorPane, activePath];
    untrack(() => preview.activeChanged());
  });
</script>

{#snippet panes()}
  <div data-slot="editor-preview-panes">
    <section aria-label={editorLabel} data-slot="editor-preview-editor">
      <div bind:this={editorPane} data-slot="editor-preview-editor-scroll">
        {#if editorSlot}
          {@render editorSlot({ value: shownValue, update, connect })}
        {:else}
          <MarkdownEditor value={shownValue} onValueChange={update} {accept} {components} {extensions} {field} {upload} {onError}>
            {#snippet children({ editor: current })}
              <EditorConnect editor={current} {connect} />
            {/snippet}
          </MarkdownEditor>
        {/if}
        {#if revealAt && activePath}
          <button aria-label={revealLabel} data-slot="editor-preview-reveal" style:--vh-editor-preview-top={revealAt.top} title={revealLabel} type="button" onclick={() => activePath && revealInPreview(activePath)}>
            <ScanEye aria-hidden="true" strokeWidth={1.75} />
          </button>
        {/if}
      </div>
      {#if status}
        <div data-slot="editor-preview-status">{@render status()}</div>
      {/if}
    </section>
    <section bind:this={previewPane} aria-label={previewLabel} data-slot="editor-preview-preview">
      {#if previewSlot}
        {@render previewSlot(render)}
      {:else}
        <BrowserFrame bind:rulers bind:viewport {defaultRulers} {defaultViewport} {url} {onRulersChange} {onViewportChange}>
          {#snippet children()}
            {@render body?.(render)}
          {/snippet}
        </BrowserFrame>
      {/if}
      {#if editor && edit?.path}
        <button data-slot="editor-preview-edit" style:--vh-editor-preview-top={edit.top} style:--vh-editor-preview-left={edit.left} type="button" onclick={() => edit?.path && focusInEditor(edit.path)}>
          <PencilLine aria-hidden="true" strokeWidth={1.75} />
          <span>{editLabel}</span>
        </button>
      {/if}
    </section>
  </div>
{/snippet}

<div data-slot="editor-preview" data-window={windowUrl ? "" : undefined}>
  {#if windowUrl}
    <BrowserFrame controls={["dots", "address"]} url={windowUrl}>
      {#snippet children()}
        {@render panes()}
      {/snippet}
    </BrowserFrame>
  {:else}
    <div data-slot="editor-preview-body">
      {@render panes()}
    </div>
  {/if}
</div>
