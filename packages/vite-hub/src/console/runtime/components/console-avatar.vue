<script setup lang="ts">
import { Avatar, AvatarFallback, AvatarImage } from "@ui-sdk/vue/avatar";
import { computed } from "vue";

import Icon from "./console-icon.vue";

/**
 * A round picture of a person, a ui-sdk `Avatar`. Without a picture, or while it loads, it shows `icon`, then `text`,
 * then the initials of `alt`. The look is the one the Console theme gave Nuxt UI's `UAvatar`.
 */
export interface ConsoleAvatarProps {
  src?: string | null;
  alt?: string;
  text?: string;
  icon?: string;
  size?: "3xs" | "2xs" | "xs" | "sm" | "md" | "lg" | "xl";
}

const props = withDefaults(defineProps<ConsoleAvatarProps>(), { size: "md" });
const emit = defineEmits<{ status: [status: string] }>();

const sizes = {
  "3xs": "size-4 text-[8px]",
  "2xs": "size-5 text-[10px]",
  "xs": "size-6 text-xs",
  "sm": "size-7 text-sm",
  "md": "size-8 text-base",
  "lg": "size-9 text-lg",
  "xl": "size-12 text-xl",
};

const fallback = computed(() => props.text || (props.alt ?? "").split(" ").map(word => word.charAt(0)).join("").slice(0, 2) || " ");
</script>

<template>
  <Avatar class="inline-flex shrink-0 select-none items-center justify-center rounded-full align-middle bg-elevated" :class="sizes[size]" @loading-status-change="emit('status', $event)">
    <AvatarImage v-if="src" :src="src" :alt="alt" class="h-full w-full rounded-[inherit] object-cover" />
    <AvatarFallback v-if="icon">
      <Icon :name="icon" class="shrink-0 text-muted" />
    </AvatarFallback>
    <AvatarFallback v-else class="truncate font-medium text-muted">{{ fallback }}</AvatarFallback>
  </Avatar>
</template>
