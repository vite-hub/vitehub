<script setup lang="ts">
const props = defineProps<{ suspended: boolean }>()
const open = ref(false)

watch(() => props.suspended, (suspended) => {
  if (suspended) open.value = false
})

function updateOpen(next: boolean) {
  open.value = !props.suspended && next
}
</script>

<template>
  <UTooltip :disabled="false" :open="!suspended && open" @update:open="updateOpen">
    <slot />
  </UTooltip>
</template>
