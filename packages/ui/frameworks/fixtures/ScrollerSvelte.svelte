<script lang="ts">
  import type { ChatStatus, UIMessage } from "ai";
  import { Chat } from "../.generated/svelte/components/vitehub/chat/index.ts";
  import { extend, initial, message, older } from "./scroller-messages.ts";

  let messages = $state.raw<UIMessage[]>(initial());
  let edgeThreshold = $state(8);
  let status = $state<ChatStatus>("ready");

  Object.assign(window, {
    scroller: {
      grow: (id: string, text: string) => { messages = extend(messages, id, text); },
      prepend: (count: number) => { messages = older(messages, count); },
      send: (id: string, text: string) => { messages = [...messages, message(id, "user", text)]; },
      setEdgeThreshold: (next: number) => { edgeThreshold = next; },
      setStatus: (next: ChatStatus) => { status = next; },
    },
  });
</script>

<div style="height: 20rem; min-width: 0">
  <Chat {edgeThreshold} {messages} {status} />
</div>
