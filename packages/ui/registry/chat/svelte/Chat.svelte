<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessagePartsOverrides } from "../../message-parts/svelte/index.ts";
  import type { ChatProps as ChatContract, ChatSlots } from "../types.ts";

  type Replaced = "step" | "fallback";
  type Own = Pick<ChatSlots, "default" | "message" | "scroll-button" | "scroll-button-icon" | "composer" | "leading" | "header" | "actions" | Replaced>;

  export type ChatProps = SvelteProps<ChatContract, NoEmits, Own> & MessagePartsOverrides & { activity?: Snippet<[{ label: string }]> } & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof ChatSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../chat.css";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { ChatMessage } from "../../chat-message/svelte/index.ts";
  import { chatActivity } from "../activity.ts";
  import MessageScroller from "./MessageScroller.svelte";
  import MessageScrollerButton from "./MessageScrollerButton.svelte";
  import MessageScrollerContent from "./MessageScrollerContent.svelte";
  import MessageScrollerItem from "./MessageScrollerItem.svelte";
  import MessageScrollerViewport from "./MessageScrollerViewport.svelte";

  let {
    messages = [],
    status = "ready",
    scrollButtonLabel = "Scroll to end",
    edgeThreshold = 8,
    previousItemPeek = 64,
    message: messageSlot,
    activity: statusRow,
    "scroll-button": scrollButton,
    "scroll-button-icon": scrollButtonIcon,
    composer,
    children,
    leading,
    header,
    actions,
    markdown,
    part,
    text,
    reasoning,
    tool,
    source,
    file,
    step,
    fallback,
    ...rest
  }: ChatProps = $props();

  const busy = $derived(status === "streaming" || status === "submitted");
  const activity = $derived(chatActivity(messages, status));
  const ids = $derived(messages.map((message) => message.id));
</script>

<MessageScroller {edgeThreshold} {previousItemPeek}>
  {#snippet render({ props: scroller })}
    <div {...scroller} {...rest} data-slot="chat">
      <MessageScrollerViewport>
        <MessageScrollerContent aria-busy={busy ? "true" : undefined} items={ids}>
          {#each messages as message, index (message.id)}
            <MessageScrollerItem messageId={message.id} scrollAnchor={message.role === "user" && index === messages.length - 1 && status !== "submitted"}>
              {#if messageSlot}
                {@render messageSlot({ message, index })}
              {:else}
                <ChatMessage {message} streaming={index === messages.length - 1 && busy} {leading} {header} {actions} {markdown} {part} {text} {reasoning} {tool} {source} {file} {step} {fallback} />
              {/if}
            </MessageScrollerItem>
          {/each}
          {#if activity}
            {#if statusRow}
              {@render statusRow({ label: activity })}
            {:else}
              <p data-slot="chat-status" role="status">
                <span aria-hidden="true" data-slot="chat-status-dot"></span>
                <span data-slot="chat-status-label">{activity}</span>
              </p>
            {/if}
          {/if}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton aria-label={scrollButtonLabel}>
        {#if scrollButtonIcon}{@render scrollButtonIcon()}{:else}<ChevronDown aria-hidden="true" />{/if}
        {#if scrollButton}{@render scrollButton()}{:else}{scrollButtonLabel}{/if}
      </MessageScrollerButton>
      {#if composer}<div data-slot="chat-composer">{@render composer()}</div>{/if}
      {@render children?.()}
    </div>
  {/snippet}
</MessageScroller>
