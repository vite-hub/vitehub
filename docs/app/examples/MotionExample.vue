<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui";
import { ref } from "vue";

const saved = ref(false);
const saves = ref(41);

function toggle() {
  saved.value = !saved.value;
  saves.value += saved.value ? 1 : -1;
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-4">
    <Button variant="outline" @click="toggle">
      <template #leading>
        <SwapIcon :name="saved ? 'i-lucide-check' : 'i-lucide-bookmark'" :enter="saved ? 'draw' : undefined" v-slot="{ name }">
          <Icon :name="name" />
        </SwapIcon>
      </template>
      Save
    </Button>
    <MorphText :text="saved ? 'Saved to your list' : 'Not saved'" class="text-sm text-muted" />
    <span class="text-sm text-muted"><RollNumber :value="saves" /> saves</span>
  </div>
</template>
