<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { TriggerMenu, TriggerMenuContent, TriggerMenuGroup, TriggerMenuGroupLabel, TriggerMenuItem, TriggerMenuItemIcon, TriggerMenuList, TriggerMenuSeparator, TriggerMenuStatus } from "@ui-sdk/svelte/trigger-menu";
  import { runSuggestion, suggestionGroups, suggestionTrigger, tiptapAdapter } from "@vite-hub/ui/editor/core";
  import type { EditorHandlers, EditorSuggestionMenuItem } from "@vite-hub/ui/editor/core";
  import EditorIcon from "./EditorIcon.svelte";

  let { editor, handlers, items }: { editor: Editor; handlers: EditorHandlers; items: EditorSuggestionMenuItem[] } = $props();

  const triggers = [suggestionTrigger("/")];
  let query = $state("");
  const adapter = $derived(editor.isDestroyed ? undefined : tiptapAdapter(editor));
  const shown = $derived(suggestionGroups({ items, query, filterFields: ["label"], limit: 42 }));
</script>

<TriggerMenu
  editor={adapter}
  loop
  {triggers}
  onQueryChange={next => { query = next; }}
  onSelect={(value, details) => {
    details.preventDefault();
    runSuggestion(editor, handlers, shown.flat, value, details.match);
  }}
>
  <TriggerMenuStatus class="vh-editor-suggestion-menu__status" />
  <TriggerMenuContent align="start" class="vh-editor-suggestion-menu" collisionPadding={8} side="bottom" sideOffset={8}>
    <TriggerMenuList aria-label="Insert block">
      {#each shown.groups as group, groupIndex}
        {#if groupIndex}<TriggerMenuSeparator />{/if}
        <TriggerMenuGroup>
          {#each group as item}
            {#if item.type === "label"}
              <TriggerMenuGroupLabel class={item.class}>{item.label}</TriggerMenuGroupLabel>
            {:else if item.type === "separator"}
              <TriggerMenuSeparator />
            {:else}
              <TriggerMenuItem class={item.class} disabled={item.disabled} keywords={item.keywords} label={item.label} value={String(shown.indexOf.get(item) ?? -1)}>
                {#if item.icon}<TriggerMenuItemIcon><EditorIcon name={item.icon} /></TriggerMenuItemIcon>{/if}
                <span data-slot="editor-suggestion-text">
                  <span data-slot="editor-suggestion-label">{item.label}</span>
                  {#if item.description}<span data-slot="editor-suggestion-description">{item.description}</span>{/if}
                </span>
              </TriggerMenuItem>
            {/if}
          {/each}
        </TriggerMenuGroup>
      {/each}
    </TriggerMenuList>
  </TriggerMenuContent>
</TriggerMenu>
