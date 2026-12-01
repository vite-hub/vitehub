<script setup lang="ts">
import "../core/vitehub.css";
import "./chat-message.css";
import type { UIMessage } from "ai";
import { computed } from "vue";
import { Bubble, BubbleContent } from "../bubble/index.ts";
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "../message/index.ts";
import { MessageParts } from "../message-parts/index.ts";
import type { MessagePartsSlots } from "../message-parts/types.ts";
import type { ChatMessageProps, ChatMessageSlots } from "./types.ts";

defineOptions({ name: "ChatMessage", inheritAttrs: false });
const { message, streaming = false } = defineProps<ChatMessageProps>();
const slots = defineSlots<ChatMessageSlots>();
const roles: Record<UIMessage["role"], string> = { assistant: "Assistant", system: "System", user: "User" };
const own = new Set(["default", "leading", "header", "actions"]);
const partSlots = () => (Object.keys(slots) as (keyof ChatMessageSlots)[])
  .filter((name): name is keyof MessagePartsSlots => !own.has(name));
const user = computed(() => message.role === "user");
</script>

<template>
  <div
    v-bind="$attrs"
    :id="message.id"
    data-slot="chat-message"
    :data-role="message.role"
    :aria-label="typeof $attrs['aria-label'] === 'string' ? $attrs['aria-label'] : `${roles[message.role] ?? 'System'} message`"
  >
    <Message :align="user ? 'end' : 'start'">
      <MessageAvatar v-if="slots.leading"><slot name="leading" :message="message" /></MessageAvatar>
      <MessageContent>
        <MessageHeader v-if="slots.header"><slot name="header" :message="message" /></MessageHeader>
        <slot :message="message">
          <Bubble v-if="user" align="end" variant="soft">
            <BubbleContent>
              <MessageParts :parts="message.parts" :streaming="streaming">
                <template v-for="name in partSlots()" #[name]="scope"><slot :name="name as never" v-bind="scope" /></template>
              </MessageParts>
            </BubbleContent>
          </Bubble>
          <MessageParts v-else :parts="message.parts" :streaming="streaming">
            <template v-for="name in partSlots()" #[name]="scope"><slot :name="name as never" v-bind="scope" /></template>
          </MessageParts>
        </slot>
        <MessageFooter v-if="slots.actions"><slot name="actions" :message="message" /></MessageFooter>
      </MessageContent>
    </Message>
  </div>
</template>
