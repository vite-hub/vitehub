<script setup lang="ts">
import { ref } from "vue";
import { DeviceFrame, type DeviceFrameSize } from "../device-frame/index.ts";

const size = ref<DeviceFrameSize>({ on: true, id: "iphone", width: 393, height: 852, zoom: null });
</script>

<template>
  <div data-slot="example-device-frame" style="display: flex; flex-direction: column; height: 32rem">
    <DeviceFrame v-model="size">
      <div style="display: flex; flex-direction: column; gap: 0.75rem; height: 100%; padding: 1.5rem; font-size: 0.875rem">
        <p style="margin: 0; font-weight: 500">{{ size.width }} × {{ size.height }}</p>
        <p style="margin: 0">This page gets exactly that many CSS pixels, so its media queries see the device.</p>
      </div>
    </DeviceFrame>
    <button v-if="!size.on" data-slot="example-device-frame-on" style="align-self: flex-start; margin: 0.75rem" type="button" @click="size = { ...size, on: true }">Device mode</button>
  </div>
</template>
