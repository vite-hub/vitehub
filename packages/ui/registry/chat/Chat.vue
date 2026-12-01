<script setup lang="ts">
import "../core/vitehub.css";
import "./chat.css";
import { ChevronDown } from "@lucide/vue";
import { computed } from "vue";
import { ChatMessage } from "../chat-message/index.ts";
import type { ChatMessageSlots } from "../chat-message/types.ts";
import { chatActivity } from "./activity.ts";
import MessageScroller from "./MessageScroller.vue";
import MessageScrollerButton from "./MessageScrollerButton.vue";
import MessageScrollerContent from "./MessageScrollerContent.vue";
import MessageScrollerItem from "./MessageScrollerItem.vue";
import MessageScrollerViewport from "./MessageScrollerViewport.vue";
import type { ChatProps, ChatSlots } from "./types.ts";

defineOptions({ name: "Chat", inheritAttrs: false });
const { messages = [], status = "ready", scrollButtonLabel = "Scroll to end", edgeThreshold = 8, previousItemPeek = 64 } = defineProps<ChatProps>();
const slots = defineSlots<ChatSlots>();
const own = new Set(["composer", "default", "message", "scroll-button", "scroll-button-icon", "status"]);
const messageSlots = () => (Object.keys(slots) as (keyof ChatSlots)[])
  .filter((name): name is Exclude<keyof ChatMessageSlots, "default"> => !own.has(name));
const busy = computed(() => status === "streaming" || status === "submitted");
const activity = computed(() => chatActivity(messages, status));
const ids = computed(() => messages.map((message) => message.id));
</script>

<template>
  <MessageScroller :edge-threshold="edgeThreshold" :previous-item-peek="previousItemPeek">
    <template #render="{ props: part }">
      <div v-bind="{ ...part, ...$attrs }" data-slot="chat">
        <MessageScrollerViewport>
          <MessageScrollerContent :aria-busy="busy ? 'true' : undefined" :items="ids">
            <MessageScrollerItem
              v-for="(message, index) in messages"
              :key="message.id"
              :message-id="message.id"
              :scroll-anchor="message.role === 'user' && index === messages.length - 1 && status !== 'submitted'"
            >
              <slot name="message" :message="message" :index="index">
                <ChatMessage :message="message" :streaming="index === messages.length - 1 && busy">
                  <template v-for="name in messageSlots()" #[name]="scope"><slot :name="name as never" v-bind="scope" /></template>
                </ChatMessage>
              </slot>
            </MessageScrollerItem>
            <template v-if="activity">
              <slot name="status" :label="activity">
                <p data-slot="chat-status" role="status">
                  <span aria-hidden="true" data-slot="chat-status-dot" />
                  <span data-slot="chat-status-label">{{ activity }}</span>
                </p>
              </slot>
            </template>
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton :aria-label="scrollButtonLabel">
          <slot name="scroll-button-icon"><ChevronDown aria-hidden="true" /></slot>
          <slot name="scroll-button">{{ scrollButtonLabel }}</slot>
        </MessageScrollerButton>
        <div v-if="slots.composer" data-slot="chat-composer"><slot name="composer" /></div>
        <slot />
      </div>
    </template>
  </MessageScroller>
</template>
