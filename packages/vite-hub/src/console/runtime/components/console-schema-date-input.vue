<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import {
  Calendar,
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
} from "@ui-sdk/vue/calendar";
import { DateInput, DateInputSegment } from "@ui-sdk/vue/date-input";
import { TimeInput, TimeInputSegment } from "@ui-sdk/vue/time-input";
import { computed, ref } from "vue";

import Icon from "./console-icon.vue";
import ConsolePopover from "./console-popover.vue";
/** The control of a schema form date field: a date, or a UTC date and time with `kind: "date-time"`. */
const props = defineProps<{
  disabled?: boolean;
  id: string;
  invalid?: boolean;
  kind: "date" | "date-time";
  label: string;
}>();

const model = defineModel<unknown>();

// Dates are stored as ISO strings. A date field keeps `YYYY-MM-DD`; a date-time field edits the UTC date and time.
function stored(): string {
  return String(model.value) === model.value ? model.value : "";
}
const date = computed<string | null>({
  get: () => (/^\d{4}-\d{2}-\d{2}/.test(stored()) ? stored().slice(0, 10) : null),
  set: (value) => {
    if (!value) {
      model.value = undefined;
      return;
    }
    model.value = props.kind === "date" ? value : `${value}T${time.value ?? "00:00"}:00.000Z`;
  },
});
const time = computed<string | null>({
  get: () => /T(\d{2}:\d{2})/.exec(stored())?.[1] ?? null,
  set: (value) => {
    if (!date.value) return;
    model.value = `${date.value}T${value ?? "00:00"}:00.000Z`;
  },
});
const calendarOpen = ref(false);

function pick(value: string | null) {
  date.value = value;
  calendarOpen.value = false;
}
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-center gap-x-1">
    <!-- The calendar button sits outside DateInput: a click inside its root focuses the nearest segment. -->
    <div class="relative inline-flex">
      <DateInput
        v-model:value="date"
        data-console="date-input"
        data-trailing
        :data-invalid="invalid ? '' : undefined"
        :disabled="disabled || undefined"
      >
        <template #default="{ state }">
          <DateInputSegment
            v-for="(segment, index) in state.segments"
            :id="index === 0 ? id : undefined"
            :key="segment.key"
            :segment="segment"
            :data-console="segment.editable ? 'date-segment' : 'date-literal'"
            :aria-label="segment.editable ? `${kind === 'date-time' ? `${label} date` : label}, ${segment.label}` : undefined"
            :aria-invalid="segment.editable && invalid ? 'true' : undefined"
          />
        </template>
      </DateInput>
      <span data-console="date-trailing">
        <ConsolePopover v-model:open="calendarOpen" align="start">
          <Button :aria-label="`Pick ${label.toLowerCase()} from a calendar`" data-variant="ghost" data-size="xs" data-square :disabled="disabled"><Icon name="i-lucide-calendar" data-slot="leadingIcon" /></Button>
          <template #content>
            <Calendar :value="date" weekday-format="narrow" class="p-2 tabular-nums" @update:value="pick">
              <div data-console="calendar-header">
                <CalendarPrevious data-console="calendar-nav"><Icon name="i-lucide-chevron-left" data-console="calendar-nav-icon" /></CalendarPrevious>
                <CalendarHeading data-console="calendar-heading" />
                <CalendarNext data-console="calendar-nav"><Icon name="i-lucide-chevron-right" data-console="calendar-nav-icon" /></CalendarNext>
              </div>
              <CalendarGrid data-console="calendar-grid">
                <CalendarWeekdays v-slot="{ index }" data-console="calendar-weekdays">
                  <CalendarWeekday :index="index" data-console="calendar-weekday" />
                </CalendarWeekdays>
                <CalendarWeeks v-slot="{ cell }" data-console="calendar-weeks">
                  <CalendarDay :value="cell.date" data-console="calendar-day" />
                </CalendarWeeks>
              </CalendarGrid>
            </Calendar>
          </template>
        </ConsolePopover>
      </span>
    </div>
    <template v-if="kind === 'date-time'">
      <TimeInput
        v-model:value="time"
        data-console="date-input"
        :hour-cycle="24"
        :disabled="disabled || !date || undefined"
      >
        <template #default="{ state }">
          <TimeInputSegment
            v-for="segment in state.segments"
            :key="segment.key"
            :segment="segment"
            :data-console="segment.editable ? 'date-segment' : 'date-literal'"
            :aria-label="segment.editable ? `${label} time, UTC, ${segment.label}` : undefined"
          />
        </template>
      </TimeInput>
      <span class="text-xs text-dimmed">UTC</span>
    </template>
  </div>
</template>
