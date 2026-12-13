<script setup lang="ts">
import { notModified } from "vite-hub/compress";

const etag = '"v1"';
const cached = ref(false);
const response = computed(() => {
  const request = new Request("https://example.com/products", {
    headers: cached.value ? { "If-None-Match": etag } : {},
  });
  return notModified(request, etag) ?? Response.json([{ name: "Notebook" }], { headers: { ETag: etag } });
});
</script>

<template>
  <div class="mx-auto max-w-md rounded-xl border border-default bg-default p-4 shadow-sm sm:p-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <code class="text-sm text-highlighted">GET /products</code>
      <UButton
        color="neutral"
        variant="outline"
        :label="cached ? 'Reset example' : 'Request again'"
        @click="cached = !cached"
      />
    </div>
    <p class="my-3 font-mono text-xs text-muted">
      {{ cached ? `If-None-Match: ${etag}` : "First request" }}
    </p>
    <div aria-live="polite" class="border-t border-default pt-3">
      <p :key="response.status" class="status flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-highlighted">
        <span>{{ response.status }} {{ response.status === 304 ? 'Not Modified' : 'OK' }}</span>
        <span class="font-mono text-xs text-muted">ETag: {{ response.headers.get("etag") }}</span>
      </p>
      <p class="mt-1 text-sm text-muted">{{ response.body ? 'Download the product list.' : 'Reuse the cached list. No response body.' }}</p>
    </div>
  </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .status {
    animation: reveal 180ms ease-out;
  }
}
@keyframes reveal {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
}
</style>
