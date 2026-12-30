<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessagePartsOverrides } from "../../message-parts/svelte/index.ts";
  import type { ChatSessionProps as ChatSessionContract, ChatSessionSlots } from "../types.ts";

  type Own = Pick<ChatSessionSlots, "default" | "message" | "scroll-button" | "scroll-button-icon" | "composer" | "leading" | "header" | "footer" | "actions" | "step" | "fallback">;

  export type ChatSessionProps = SvelteProps<ChatSessionContract, NoEmits, Own> & MessagePartsOverrides & { activity?: Snippet<[{ label: string }]> } & Omit<HTMLAttributes<HTMLElement>, "children" | keyof ChatSessionSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../chat-session.css";
  import { Chat } from "../../chat/svelte/index.ts";

  let {
    session,
    status = "ready",
    header,
    footer,
    activity,
    message,
    "scroll-button": scrollButton,
    "scroll-button-icon": scrollButtonIcon,
    composer,
    children,
    leading,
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
  }: ChatSessionProps = $props();

  const label = $derived(typeof rest["aria-label"] === "string" ? rest["aria-label"] : session.title ?? "Agent session");
</script>

<section {...rest} data-slot="chat-session" aria-label={label} data-session-id={session.id}>
  {#if header}
    {@render header({ session })}
  {:else if session.title}
    <header data-slot="chat-session-header">
      <h2 data-slot="chat-session-title">{session.title}</h2>
    </header>
  {/if}
  <Chat messages={session.messages} {status} {message} {activity} scroll-button={scrollButton} scroll-button-icon={scrollButtonIcon} {composer} {children} {leading} {actions} {markdown} {part} {text} {reasoning} {tool} {source} {file} {step} {fallback} />
  {@render footer?.({ session })}
</section>
