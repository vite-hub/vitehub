<script setup lang="ts">
import { ref } from "vue";
import { BrowserFrame } from "../../../registry/browser-frame/index.ts";

const asked = ref(0);
const box = "display: flex; flex-direction: column; height: 18rem";
const bands = [{ label: "Small", width: 200 }, { label: "Medium", width: 360 }];
</script>

<template>
  <div data-slot="example-browser-frame-states">
    <div data-slot="example-free" :style="box">
      <BrowserFrame :breakpoints="bands" default-rulers default-viewport="mobile" label="Preview" open-label="Open" reload-label="Again" rulers-label="Measure" url="free.test" viewport-label="Screen">
        <template #start><span data-slot="example-start">Start</span></template>
        <template #actions><span data-slot="example-actions">Actions</span></template>
        <template #end><span data-slot="example-end">End</span></template>
        <template #address-leading><span data-slot="example-leading">L</span></template>
        <template #address-trailing><span data-slot="example-trailing">T</span></template>
        <template #default="{ viewport, width }"><p>Free {{ viewport }} {{ width }}</p></template>
      </BrowserFrame>
    </div>
    <div data-slot="example-refused" :style="box">
      <BrowserFrame :controls="['viewport', 'rulers']" :rulers="false" viewport="desktop" @update:rulers="asked += 1" @update:viewport="asked += 1">
        <p data-slot="example-asked">Asked {{ asked }}</p>
      </BrowserFrame>
    </div>
    <div data-slot="example-bare" :style="box">
      <BrowserFrame :controls="[]"><p>Bare</p></BrowserFrame>
    </div>
  </div>
</template>
