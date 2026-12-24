<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DocumentHeaderRowProps, DocumentHeaderRowSlots } from "../types.ts";

  let { label, control, description, error, missing, wide, icon, "label-trailing": labelTrailing, children, ...rest }: SvelteProps<DocumentHeaderRowProps, NoEmits, DocumentHeaderRowSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> = $props();
</script>

<div {...rest} data-slot="document-header-row" data-wide={wide ? "" : undefined} data-error={error ? "" : undefined}>
  <dt data-slot="document-header-label" title={description}>
    {#if icon}<span data-slot="document-header-label-icon" aria-hidden="true">{@render icon()}</span>{/if}
    {#if control}<label for={control} data-slot="document-header-label-text">{label}</label>{:else}<span data-slot="document-header-label-text">{label}</span>{/if}
    {#if missing}<span data-slot="document-header-missing" aria-hidden="true"></span>{/if}
    {@render labelTrailing?.()}
  </dt>
  <dd data-slot="document-header-value">
    {@render children?.()}
    {#if error}<p id={control ? `${control}-error` : undefined} data-slot="document-header-error">{error}</p>{/if}
  </dd>
</div>
