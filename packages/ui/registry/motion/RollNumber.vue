<script lang="ts">
type RollNumberFn = typeof import("../../src/motion/helpers/number.ts").rollNumber;

let loadedRollNumber: RollNumberFn | undefined;
let pendingRollNumber: Promise<RollNumberFn> | undefined;

function loadRollNumber(): Promise<RollNumberFn> {
  return (pendingRollNumber ??= import("../../src/motion/helpers/number.ts").then(
    (motion) => (loadedRollNumber = motion.rollNumber),
    (error) => {
      pendingRollNumber = undefined;
      throw error;
    },
  ));
}

function isMotionOff(element: Element): boolean {
  let node: Element | null = element;
  while (node) {
    if (node.closest('[data-motion="none"]')) return true;
    const root = node.getRootNode();
    node = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}
</script>

<script setup lang="ts">
import "./motion.css";
import { type ComponentPublicInstance, createTextVNode, onBeforeUnmount, shallowRef, type VNode, watch } from "vue";
import { elementOf } from "./element.ts";
import type { RollNumberProps, RollNumberSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const props = defineProps<RollNumberProps>();
defineSlots<RollNumberSlots<VNode>>();

const format = (value: number) => props.text ?? (props.format ?? String)(value);
const seed = format(props.value);
const element = shallowRef<HTMLElement>();
let shownValue = props.value;
let shownText = seed;
let seededRoot: HTMLElement | undefined;
let runId = 0;
let active = true;

onBeforeUnmount(() => {
  active = false;
});

function setElement(value: Element | ComponentPublicInstance | null) {
  const next = elementOf(value);
  if (!next) return;
  if (element.value && next !== element.value) {
    const currentText = format(props.value);
    next.textContent = currentText;
    shownValue = props.value;
    shownText = currentText;
    seededRoot = undefined;
  }
  element.value = next;
}

function setPlainText(root: HTMLElement, value: number, text: string) {
  if (root.textContent !== text) root.textContent = text;
  shownValue = value;
  shownText = text;
}

function applyRoll(roll: RollNumberFn, root: HTMLElement, value: number, prevValue: number, prevText: string) {
  if (seededRoot !== root) {
    roll(root, prevValue, () => prevText);
    seededRoot = root;
  }
  roll(root, value, format);
  shownValue = value;
  shownText = format(value);
}

watch(() => [element.value, props.value, props.text, props.format] as const, ([root, value]) => {
  if (!root) return;
  const generation = ++runId;
  const nextText = format(value);
  if (nextText === shownText && value === shownValue) return;
  const prevValue = shownValue;
  const prevText = shownText;
  if (loadedRollNumber) {
    applyRoll(loadedRollNumber, root, value, prevValue, prevText);
    return;
  }
  if (!root.isConnected || typeof requestAnimationFrame !== "function" || isMotionOff(root)) {
    setPlainText(root, value, nextText);
    return;
  }
  void loadRollNumber().then(
    (roll) => {
      if (!active || generation !== runId || element.value !== root) return;
      applyRoll(roll, root, value, prevValue, prevText);
    },
    () => {
      if (!active || generation !== runId || element.value !== root) return;
      setPlainText(root, value, nextText);
    },
  );
}, { flush: "post" });
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'roll-number', ref: setElement }" :children="createTextVNode(seed)">
    <span v-bind="$attrs" :ref="setElement" data-slot="roll-number">{{ seed }}</span>
  </slot>
</template>
