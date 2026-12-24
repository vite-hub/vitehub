<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessagePartsOverrides } from "../../message-parts/svelte/index.ts";
  import type { ChatMessageProps as ChatMessageContract, ChatMessageSlots } from "../types.ts";

  export type ChatMessageProps = SvelteProps<ChatMessageContract, NoEmits, Pick<ChatMessageSlots, "default" | "leading" | "header" | "actions" | "step" | "fallback">> & MessagePartsOverrides & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof ChatMessageSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../chat-message.css";
  import type { UIMessage } from "ai";
  import { Bubble, BubbleContent } from "../../bubble/svelte/index.ts";
  import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "../../message/svelte/index.ts";
  import { MessageParts } from "../../message-parts/svelte/index.ts";

  let { message, streaming = false, children, leading, header, actions, markdown, part, text, reasoning, tool, source, file, step, fallback, ...rest }: ChatMessageProps = $props();

  const roles: Record<UIMessage["role"], string> = { assistant: "Assistant", system: "System", user: "User" };
  const user = $derived(message.role === "user");
  const label = $derived(typeof rest["aria-label"] === "string" ? rest["aria-label"] : `${roles[message.role] ?? "System"} message`);
</script>

{#snippet parts()}
  <MessageParts parts={message.parts} {streaming} {markdown} {part} {text} {reasoning} {tool} {source} {file} {step} {fallback} />
{/snippet}

<div {...rest} id={message.id} data-slot="chat-message" data-role={message.role} aria-label={label}>
  <Message align={user ? "end" : "start"}>
    {#if leading}<MessageAvatar>{@render leading({ message })}</MessageAvatar>{/if}
    <MessageContent>
      {#if header}<MessageHeader>{@render header({ message })}</MessageHeader>{/if}
      {#if children}
        {@render children({ message })}
      {:else if user}
        <Bubble align="end" variant="soft"><BubbleContent>{@render parts()}</BubbleContent></Bubble>
      {:else}
        {@render parts()}
      {/if}
      {#if actions}<MessageFooter>{@render actions({ message })}</MessageFooter>{/if}
    </MessageContent>
  </Message>
</div>
