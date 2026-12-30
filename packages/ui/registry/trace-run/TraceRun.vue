<script setup lang="ts" generic="Run extends TraceRunData">
import "../core/vitehub.css";
import "./trace-run.css";
import { Circle, CircleCheck, CircleDashed, CircleMinus, CircleX } from "@lucide/vue";
import { reactive, type Component, type PropType } from "vue";
import { CodeBlock, CodeBlockContent } from "../code-block/index.ts";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../trace/index.ts";
import { payloadText } from "../../../internal/src/payload-text.ts";
import { attributesOf, describeStatus, lineStatus } from "./format.ts";
import type { TraceRunData, TraceRunSlots } from "./types.ts";

defineOptions({ name: "TraceRun" });
const { run, defaultOpen } = defineProps({
  run: { type: Object as PropType<Run>, required: true },
  defaultOpen: { type: Boolean, default: false },
});
defineSlots<TraceRunSlots<Run>>();

const icons: Record<string, Component> = { cancelled: CircleMinus, completed: CircleCheck, failed: CircleX, running: CircleDashed };
const iconOf = (status: string) => (Object.hasOwn(icons, status) ? icons[status] : Circle);
const openedSteps = reactive(new Set<string>());
const stepEntries = () => run.steps.map((step) => ({ step, attributes: attributesOf(step) }));
function markStepOpen(id: string, open: boolean) {
  if (open) openedSteps.add(id);
}
</script>

<template>
  <div data-slot="trace-run" :data-run-status="run.status">
    <TraceCollapsible :default-open="defaultOpen">
      <TraceCollapsibleTrigger>
        <TraceLine :status="lineStatus(run.status)">
          <TraceIcon><component :is="iconOf(run.status)" /></TraceIcon>
          <TraceTitle><slot name="title" :run="run">Trace {{ run.id }}</slot></TraceTitle>
          <TraceDescription>{{ describeStatus(run.status, run.durationMs) }}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <TraceLine v-if="run.steps.length === 0" status="pending"><TraceTitle>No steps recorded.</TraceTitle></TraceLine>
        <Trace v-else>
          <template v-for="{ step, attributes } in stepEntries()" :key="step.id">
            <div v-if="$slots.step" :aria-label="step.name" :data-trace-step="step.status" role="group"><slot name="step" :step="step" /></div>
            <TraceCollapsible v-else-if="attributes" :aria-label="step.name" :data-trace-step="step.status" role="group" @update:open="markStepOpen(step.id, $event)">
              <TraceCollapsibleTrigger>
                <TraceLine :status="lineStatus(step.status)">
                  <TraceIcon><component :is="iconOf(step.status)" /></TraceIcon>
                  <TraceTitle>{{ step.name }}</TraceTitle>
                  <TraceDescription>{{ describeStatus(step.status, step.durationMs) }}</TraceDescription>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <CodeBlock v-if="openedSteps.has(step.id)" size="sm"><CodeBlockContent wrap>{{ payloadText(attributes) }}</CodeBlockContent></CodeBlock>
              </TraceCollapsibleContent>
            </TraceCollapsible>
            <div v-else :aria-label="step.name" :data-trace-step="step.status" role="group">
              <TraceLine :status="lineStatus(step.status)">
                <TraceIcon><component :is="iconOf(step.status)" /></TraceIcon>
                <TraceTitle>{{ step.name }}</TraceTitle>
                <TraceDescription>{{ describeStatus(step.status, step.durationMs) }}</TraceDescription>
              </TraceLine>
            </div>
          </template>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </div>
</template>
