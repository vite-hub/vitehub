<script setup lang="ts">
import "./workbench-example.css";
import { Globe, History, ListTree } from "@lucide/vue";
import { Workbench, type WorkbenchSurface } from "../workbench/index.ts";

const surfaces: WorkbenchSurface[] = [
  { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
  { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];
</script>

<template>
  <div data-slot="example-workbench" class="example-workbench">
    <Workbench :surfaces="surfaces" default-surface="browser" default-panel-open>
      <main>Editor</main>
      <template #surface="{ surface }">
        <label>{{ surface.label }} <input :data-surface="surface.id"></label>
      </template>
    </Workbench>
  </div>
</template>
