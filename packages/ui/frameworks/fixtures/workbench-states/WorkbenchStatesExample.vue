<script setup lang="ts">
import { Globe, History, ListTree, Star } from "@lucide/vue";
import { ref } from "vue";
import { Workbench } from "../../../registry/workbench/index.ts";
import type { WorkbenchSurface } from "../../../registry/workbench/index.ts";

const frame = "height: 22rem; contain: layout; overflow: hidden";
const three: WorkbenchSurface[] = [
  { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
  { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];
const one: WorkbenchSurface[] = [{ id: "browser", label: "Browser", icon: Globe }];
const many: WorkbenchSurface[] = Array.from({ length: 10 }, (_, index) => ({ id: `tab-${index + 1}`, label: `Tab number ${index + 1}`, icon: Star }));
const rest = ref(three);
const surface = ref<string | null>("browser");
const open = ref(true);
const changes = ref(0);
</script>

<template>
  <div data-slot="example-workbench-states">
    <div data-slot="example-one" :style="frame">
      <Workbench :surfaces="one" default-panel-open default-surface="browser">
        <main>Editor</main>
        <template #surface="{ surface: item }">
          <label>{{ item.label }} <input :data-surface="item.id"></label>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-many" style="width: 30rem" :style="frame">
      <Workbench :surfaces="many" default-panel-open default-surface="tab-8">
        <main>Editor</main>
        <template #surface="{ surface: item }">
          <p>{{ item.label }}</p>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-none" :style="frame">
      <Workbench :surfaces="[]" default-panel-open>
        <main>Editor</main>
      </Workbench>
    </div>
    <div data-slot="example-parts" :style="frame">
      <Workbench :surfaces="three" floating-toggle panel-label="Tools">
        <main>Editor</main>
        <template #launcher>
          <p data-slot="example-launcher">Pick a tool</p>
        </template>
        <template #panel-controls>
          <button type="button" data-slot="example-control">Control</button>
        </template>
        <template #surface="{ surface: item }">
          <p>{{ item.label }}</p>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-bound" :style="frame">
      <button type="button" data-slot="example-pick" @click="surface = 'history'">Pick history</button>
      <button type="button" data-slot="example-toggle" @click="open = !open">Toggle</button>
      <p data-slot="example-log">{{ `Surface ${surface ?? "none"}, panel ${open ? "open" : "closed"}, changes ${changes}` }}</p>
      <Workbench v-model:surface="surface" v-model:panel-open="open" :surfaces="three" @update:surface="changes += 1">
        <main>Editor</main>
        <template #surface-browser>
          <label>Browser <input data-surface="browser"></label>
        </template>
        <template #surface-outline>
          <p>Outline tree</p>
        </template>
        <template #surface="{ surface: item }">
          <p>{{ item.label }} list</p>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-float" :style="frame">
      <Workbench :surfaces="three" floatable default-panel-open default-surface="browser">
        <main>Editor</main>
        <template #surface="{ surface: item }">
          <label>{{ item.label }} <input :data-surface="item.id"></label>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-stale" :style="frame">
      <button type="button" data-slot="example-remove" @click="rest = three.filter(item => item.id !== 'outline')">Remove Outline</button>
      <Workbench :surfaces="rest" home="browser" default-panel-open default-surface="outline">
        <main>Editor</main>
        <template #surface="{ surface: item }">
          <p>{{ item.label }}</p>
        </template>
      </Workbench>
    </div>
    <div data-slot="example-home" :style="frame">
      <Workbench :surfaces="three" home="browser" floatable default-panel-open default-surface="outline">
        <main>Editor</main>
        <template #surface="{ surface: item }">
          <label>{{ item.label }} home surface <input :data-surface="item.id"></label>
        </template>
      </Workbench>
    </div>
  </div>
</template>
