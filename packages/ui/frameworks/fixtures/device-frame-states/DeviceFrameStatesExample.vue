<script setup lang="ts">
import { ref, useTemplateRef } from "vue";
import { DeviceFrame, type DeviceFrameSize, DeviceFrameToolbar } from "../../../registry/device-frame/index.ts";

const frame = useTemplateRef("frame");
const asked = ref(0);
const fixed: DeviceFrameSize = { on: true, id: "ipad", width: 820, height: 1180, zoom: 0.25 };
const bands = [{ label: "Small", width: 320 }, { label: "Medium", width: 768 }];
const box = "display: flex; flex-direction: column; height: 22rem";
</script>

<template>
  <div data-slot="example-device-frame-states">
    <div data-slot="example-free" :style="box">
      <DeviceFrame ref="frame" :breakpoints="bands" :default-value="{ on: true, zoom: 0.5 }" :inset-bottom="24" rulers storage-key="frameworks:device-frame">
        <template #toolbar>
          <DeviceFrameToolbar label="Screen">
            <template #start><span data-slot="example-start">Start</span></template>
            <template #end><span data-slot="example-end">End</span></template>
            <template #device-icon="{ kind }"><span data-slot="example-kind">{{ kind }}</span></template>
            <template #rotate-icon><span>R</span></template>
            <template #close-icon><span>C</span></template>
          </DeviceFrameToolbar>
        </template>
        <p>Free</p>
      </DeviceFrame>
      <div>
        <button data-slot="example-rotate" type="button" @click="frame?.rotate()">Rotate from outside</button>
        <button data-slot="example-fit" type="button" @click="frame?.fit()">Fit from outside</button>
      </div>
    </div>
    <div data-slot="example-refused" :style="box">
      <DeviceFrame :model-value="fixed" @update:model-value="asked += 1"><p>Refused</p></DeviceFrame>
      <p data-slot="example-asked">Asked {{ asked }}</p>
    </div>
    <div data-slot="example-off" :style="box">
      <DeviceFrame :default-value="{ on: true }" disabled rulers><p>Off</p></DeviceFrame>
    </div>
  </div>
</template>
