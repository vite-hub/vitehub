<script setup lang="ts">
const props = defineProps<{ rendered: string, block?: string, blockProps?: Record<string, unknown>, inline?: boolean }>()
const root = ref<HTMLElement>()

function runScripts() {
  const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce
  for (const old of root.value?.querySelectorAll("script") ?? []) {
    const script = document.createElement("script")
    for (const { name, value } of old.attributes) script.setAttribute(name, value)
    if (nonce) script.nonce = nonce
    script.textContent = old.textContent
    old.replaceWith(script)
  }
}
onMounted(runScripts)
watch(() => props.rendered, runScripts, { flush: "post" })
</script>

<template>
  <span v-if="inline" ref="root" class="comark-html" :data-block="block" v-html="rendered" />
  <div v-else ref="root" class="comark-html" :data-block="block" v-html="rendered" />
</template>
