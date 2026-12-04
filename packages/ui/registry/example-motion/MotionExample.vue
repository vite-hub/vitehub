<script setup lang="ts">
import { Bookmark, Check } from "@lucide/vue";
import { ref } from "vue";
import { MorphText, MotionList, RollNumber, SwapIcon } from "../motion/index.ts";

const saved = ref(false);
const saves = ref(41);
const files = ref(["index.ts", "app.vue"]);
function toggle() {
  saved.value = !saved.value;
  saves.value += saved.value ? 1 : -1;
  files.value = saved.value ? [...files.value, "saved.md"] : files.value.filter(file => file !== "saved.md");
}
</script>

<template>
  <div data-slot="example-motion" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem">
    <button data-slot="example-motion-toggle" type="button" style="display: inline-flex; align-items: center; gap: 0.375rem" @click="toggle">
      <SwapIcon :name="saved ? 'check' : 'bookmark'" :enter="saved ? 'draw' : undefined">
        <template #default="{ name }">
          <Check v-if="name === 'check'" :size="16" />
          <Bookmark v-else :size="16" />
        </template>
      </SwapIcon>
      Save
    </button>
    <MorphText :text="saved ? 'Saved to your list' : 'Not saved'" />
    <RollNumber :value="saves" />
    <MotionList>
      <template #render="{ props, children }">
        <ul v-bind="props" style="margin: 0; padding-left: 1rem">
          <component :is="children" />
        </ul>
      </template>
      <li v-for="file in files" :key="file">{{ file }}</li>
    </MotionList>
  </div>
</template>
