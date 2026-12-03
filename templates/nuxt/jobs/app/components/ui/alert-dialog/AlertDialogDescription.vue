<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { AlertDialogDescription as AlertDialogDescriptionPart } from "@ui-sdk/vue/alert-dialog";
import { cn } from "@/lib/utils";

const props = defineProps<{ class?: HTMLAttributes["class"] }>();
</script>

<template>
  <AlertDialogDescriptionPart :class="cn('m-0 -mt-2 text-sm text-muted-foreground text-pretty', props.class)">
    <slot />
  </AlertDialogDescriptionPart>
</template>
