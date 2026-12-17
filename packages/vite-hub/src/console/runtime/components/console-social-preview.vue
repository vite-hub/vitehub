<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ConsoleTextarea from "./console-textarea.vue";
import Icon from "./console-icon.vue";

const props = defineProps<{ title: string; description: string; host: string; path: string; image?: string }>();
const message = ref("");
const url = computed(() => {
  const canonical = URL.parse(props.path, `https://${props.host}`);
  return canonical && /^https?:$/.test(canonical.protocol) ? canonical : undefined;
});
const failed = ref(false);
watch(() => props.image, () => { failed.value = false; });
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-5">
    <div class="mx-auto grid max-w-md gap-6">
      <label class="grid gap-2 text-sm font-medium text-highlighted">
        Message
        <ConsoleTextarea v-model="message" autoresize :rows="2" placeholder="Try a message with this link…" class="w-full font-normal" />
      </label>
      <figure v-for="network in ['WhatsApp', 'LinkedIn', 'X']" :key="network" class="grid min-w-0 gap-2">
        <figcaption class="text-sm font-medium text-highlighted">{{ network }}</figcaption>
        <div class="overflow-hidden rounded-xl border border-default text-sm wrap-anywhere" :class="network === 'WhatsApp' ? 'bg-green-50 p-2 dark:bg-green-950' : 'bg-default'">
          <p v-if="message && network !== 'WhatsApp'" class="p-3 whitespace-pre-wrap">{{ message }}</p>
          <div class="relative overflow-hidden" :class="network === 'WhatsApp' ? 'flex items-center rounded-lg bg-black/5 dark:bg-white/5' : 'grid bg-elevated'">
            <div class="relative grid shrink-0 place-items-center bg-muted text-dimmed" :class="network === 'WhatsApp' ? 'w-20 self-stretch' : 'aspect-[1.91/1]'">
              <img v-if="image && !failed" :src="image" alt="" class="absolute inset-0 size-full object-cover" @error="failed = true">
              <Icon v-else name="i-lucide-image" class="size-5" :aria-label="image ? 'Image unavailable' : 'No image'" />
            </div>
            <div v-if="network !== 'X'" class="grid min-w-0 gap-0.5 p-3">
              <p class="line-clamp-2 font-medium text-highlighted">{{ title || "Untitled" }}</p>
              <p v-if="network === 'WhatsApp' && description" class="line-clamp-2 text-xs text-muted">{{ description }}</p>
              <p class="truncate text-xs text-muted">{{ url?.host ?? host }}</p>
            </div>
            <p v-else class="absolute inset-x-3 bottom-3 w-fit max-w-[90%] truncate rounded bg-black/75 px-2 py-1 text-xs text-white">{{ title || "Untitled" }}</p>
          </div>
          <div v-if="network === 'WhatsApp'" class="px-1 pt-2">
            <p v-if="message" class="whitespace-pre-wrap">{{ message }}</p>
            <p class="text-primary underline">{{ url?.href ?? path }}</p>
          </div>
          <p v-if="network === 'X'" class="p-3 text-xs text-muted">From {{ url?.host ?? host }}</p>
        </div>
      </figure>
    </div>
  </div>
</template>
