<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { AlertDialogTitle as AlertDialogTitlePart } from "@ui-sdk/vue/alert-dialog";
import { cn } from "@/lib/utils";

const props = defineProps<{ class?: HTMLAttributes["class"] }>();
</script>

<template>
  <AlertDialogTitlePart :class="cn('m-0 text-base font-semibold', props.class)">
    <slot />
  </AlertDialogTitlePart>
</template>
