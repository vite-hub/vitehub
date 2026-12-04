<script setup lang="ts">
import "../core/vitehub.css";
import "./calendar.css";
import { ChevronLeft, ChevronRight } from "@lucide/vue";
import {
  Calendar as CalendarPart,
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
} from "@ui-sdk/vue/calendar";
import type { CalendarEmits, CalendarProps, CalendarSlots } from "./types.ts";

const model = defineModel<string | null | undefined>({ default: undefined });
const { defaultValue, min, max, locale, weekStartsOn, disabled = false, readOnly = false } = defineProps<CalendarProps>();
defineEmits<CalendarEmits>();
defineSlots<CalendarSlots>();
</script>

<template>
  <CalendarPart
    v-model:value="model"
    :default-value="defaultValue ?? undefined"
    :min="min"
    :max="max"
    :locale="locale"
    :week-starts-on="weekStartsOn"
    :disabled="disabled || undefined"
    :read-only="readOnly || undefined"
  >
    <slot>
      <CalendarPrevious><slot name="previous-icon"><ChevronLeft aria-hidden="true" /></slot></CalendarPrevious>
      <CalendarHeading />
      <CalendarNext><slot name="next-icon"><ChevronRight aria-hidden="true" /></slot></CalendarNext>
      <CalendarGrid>
        <CalendarWeekdays v-slot="{ index }"><CalendarWeekday :index="index" /></CalendarWeekdays>
        <CalendarWeeks v-slot="{ cell }"><CalendarDay :value="cell.date" /></CalendarWeeks>
      </CalendarGrid>
    </slot>
  </CalendarPart>
</template>
