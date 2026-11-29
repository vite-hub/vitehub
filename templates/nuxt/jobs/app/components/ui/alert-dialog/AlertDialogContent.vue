<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { AlertDialogBackdrop, AlertDialogContent as AlertDialogContentPart } from "@ui-sdk/vue/alert-dialog";
import { cn } from "@/lib/utils";

const props = defineProps<{ class?: HTMLAttributes["class"] }>();
</script>

<template>
  <AlertDialogBackdrop class="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
  <AlertDialogContentPart
    :class="cn(
      'fixed top-1/2 left-1/2 z-50 m-0 grid w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border bg-background p-5 text-foreground shadow-popover outline-none',
      'transition-[opacity,scale] duration-150 ease-out data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-opacity',
      props.class,
    )"
  >
    <slot />
  </AlertDialogContentPart>
</template>
