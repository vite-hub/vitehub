<script lang="ts">
  import "../../core/vitehub.css";
  import "../tags-input.css";
  import X from "@lucide/svelte/icons/x";
  import { untrack } from "svelte";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { tagsInputParts as parts } from "./tags-input-parts.ts";
  import type { TagsInputEmits, TagsInputProps, TagsInputSlots } from "../types.ts";

  type Contract = SvelteProps<TagsInputProps, TagsInputEmits, TagsInputSlots>;

  let { value = $bindable(), defaultValue, onValueChange, placeholder, delimiter = ",", max, addOnPaste, addOnBlur = false, removeLabel = "Remove", size = "md", variant = "outline", invalid = false, disabled = false, name, "remove-icon": removeIcon, ...rest }: Contract & Omit<ComponentProps<typeof parts.Input>, keyof Contract> = $props();

  const tags = $derived(value ?? defaultValue ?? []);
  const initialTags = untrack(() => [...(value ?? defaultValue ?? [])]);
  const update = (next: string[]) => {
    value = next;
    onValueChange?.(next);
  };

  function watchReset(element: HTMLElement) {
    if (!(element instanceof HTMLInputElement)) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const reset = (event: Event) => {
      if (event.target !== element.form) return;
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (!event.defaultPrevented) update([...initialTags]);
      });
    };
    element.ownerDocument.addEventListener("reset", reset, true);
    return () => {
      clearTimeout(pending);
      element.ownerDocument.removeEventListener("reset", reset, true);
    };
  }
</script>

<parts.Root value={tags} onValueChange={update} {delimiter} {max} {addOnPaste} addOnBlur={addOnBlur || undefined} disabled={disabled || undefined} {name} data-size={size} data-variant={variant} {...(invalid ? { "data-invalid": "" } : {})}>
  {#each tags as tag (tag)}
    <parts.Item value={tag}>
      <parts.ItemText value={tag}>{tag}</parts.ItemText>
      <parts.ItemDelete value={tag}>
        {#if removeIcon}{@render removeIcon()}{:else}<X aria-hidden="true" />{/if}
        <span data-slot="tags-input-remove-label">{removeLabel}</span>
      </parts.ItemDelete>
    </parts.Item>
  {/each}
  <parts.Input {...rest} {...(invalid ? { "aria-invalid": true } : {})} {@attach watchReset} {placeholder} />
  {#if name}
    {#each tags as tag (tag)}
      <parts.HiddenInput value={tag} />
    {/each}
  {/if}
</parts.Root>
