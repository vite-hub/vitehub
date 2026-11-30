<script setup lang="ts">
/**
 * One key cap, such as `meta` or `k`. `meta` shows ⌘ on a Mac and Ctrl elsewhere. The look is the one the Console
 * theme gave Nuxt UI's `UKbd`.
 */
withDefaults(defineProps<{ value: string; size?: "sm" | "md" }>(), { size: "md" });

const apple = typeof navigator !== "undefined" && /Macintosh;/.test(navigator.userAgent);
const keys: Record<string, string> = { alt: apple ? "⌥" : "Alt", ctrl: apple ? "⌃" : "Ctrl", enter: "↵", escape: "Esc", meta: apple ? "⌘" : "Ctrl", shift: "⇧" };
</script>

<template>
  <kbd
    class="inline-flex items-center justify-center rounded-sm px-1 font-sans text-xs font-medium uppercase text-default bg-default ring ring-inset ring-accented"
    :class="size === 'sm' ? 'h-4 min-w-[16px]' : 'h-5 min-w-[20px]'"
  >{{ keys[value] ?? value }}</kbd>
</template>
