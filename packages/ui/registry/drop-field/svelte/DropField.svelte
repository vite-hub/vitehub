<script lang="ts">
  import "../../core/vitehub.css";
  import "../drop-field.css";
  import { createDropField } from "../../../src/motion/create-drop-field.ts";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLLabelAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropFieldEmits, DropFieldProps, DropFieldSlots } from "../types.ts";

  let { accept, multiple = false, disabled = false, label = "Drop files to upload", description = "or click to browse", children, onSelect, ...rest }: SvelteProps<DropFieldProps, DropFieldEmits, DropFieldSlots> & Omit<HTMLLabelAttributes, "children"> = $props();

  let over = $state(false);
  const drop: Attachment<HTMLElement> = (element) => {
    const field = createDropField(element, {
      accepts: (event) => !disabled && [...event.dataTransfer?.types ?? []].includes("Files"),
      onFiles: (files) => {
        if (files.length) onSelect?.({ files: multiple ? files : files.slice(0, 1) });
      },
    });
    const watcher = new MutationObserver(() => (over = element.dataset.over !== undefined));
    watcher.observe(element, { attributeFilter: ["data-over"] });
    return () => {
      watcher.disconnect();
      field.destroy();
    };
  };
  function pick(event: Event & { currentTarget: HTMLInputElement }) {
    const files = [...event.currentTarget.files ?? []];
    event.currentTarget.value = "";
    if (files.length) onSelect?.({ files });
  }
</script>

<label {...rest} data-slot="drop-field" data-focus-ring="" data-disabled={disabled ? "" : undefined} {@attach drop}>
  <input data-slot="drop-field-input" type="file" {accept} {multiple} {disabled} onchange={pick} />
  {#if children}
    {@render children({ over })}
  {:else}
    <span data-slot="drop-field-label">{over ? "Release to upload" : label}</span>
    {#if description}<span data-slot="drop-field-description">{description}</span>{/if}
  {/if}
</label>
