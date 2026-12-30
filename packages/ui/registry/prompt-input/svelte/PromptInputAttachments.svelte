<script lang="ts">
  import FileIcon from "@lucide/svelte/icons/file";
  import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "../../attachment/svelte/index.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PromptInputAttachmentsProps } from "../types.ts";
  import { getPromptInput } from "./prompt.ts";

  let { disabled = false }: SvelteProps<PromptInputAttachmentsProps> = $props();

  const context = getPromptInput();
</script>

{#if context && context.files.length > 0}
  <AttachmentGroup data-slot="prompt-input-attachments">
    {#each context.files as file, index (`${file.filename}-${index}`)}
      <Attachment size="xs">
        <AttachmentMedia kind={file.mediaType.startsWith("image/") ? "image" : "icon"}>
          {#if file.mediaType.startsWith("image/")}<img src={file.url} alt={file.filename ?? file.mediaType}>{:else}<FileIcon aria-hidden="true" />{/if}
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle>{file.filename ?? file.mediaType}</AttachmentTitle>
        </AttachmentContent>
        <AttachmentActions>
          <AttachmentAction label={`Remove ${file.filename ?? "attachment"}`} disabled={disabled || context.disabled} onclick={() => context.removeFile(index)} />
        </AttachmentActions>
      </Attachment>
    {/each}
  </AttachmentGroup>
{/if}
