<script setup lang="ts">
import { consoleTimeOfDay } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { peekConsoleRateLimit, resetConsoleRateLimit } from "../client/rate-limit";
import type { ConsoleRateLimitPeek } from "../client/rate-limit";
import { querySelection, useConsoleQuery } from "../client/route-query";
import { useConsoleToast } from "../client/toast";
import ConsoleConfirm from "./console-confirm.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSection from "./console-section.vue";

/**
 * Live counters of one Rate Limit. The counter belongs to a key, such as a client IP or a user ID, so the page asks for
 * the key, reads it without consuming a token, and resets it on request.
 */
const props = defineProps<{
  base: string;
  /** The stable ID of `requireRateLimit()`. */
  name: string;
  /** The access may only read Rate Limits (`"rate-limits:read"`), so the page offers no reset. */
  readOnly?: boolean;
}>();

const toast = useConsoleToast();
// The key that was read lives in the URL, so a reload or a shared link reads the same counter again.
const { key: readKey } = useConsoleQuery({ key: querySelection({ history: "replace" }) });
const key = ref(readKey.value ?? "");
const peeked = ref<ConsoleRateLimitPeek>();
// Inspection may redact the echoed key. Keep the successful request's identity for mutations.
const peekedKey = ref<string>();
const error = ref<string>();
const loading = ref(false);
const resetOpen = ref(false);
const resetting = ref(false);
let request: AbortController | undefined;

// A readable result must contain an active counter; an unavailable counter may still exist.
const canReset = computed(() => {
  if (props.readOnly) return false;
  const result = peeked.value;
  return result?.status === "unavailable" || (result?.status === "known" && result.counters.some(counter => counter.used > 0 || counter.resetAt !== undefined));
});

function message(failure: unknown, fallback: string): string {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}

function expiry(resetAt: number | undefined): string {
  return resetAt === undefined ? "–" : consoleTimeOfDay(resetAt, { seconds: true });
}

async function peek(): Promise<void> {
  const current = key.value;
  if (current === "" || loading.value) return;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  try {
    const result = await peekConsoleRateLimit(props.base, props.name, current, controller.signal);
    if (request === controller) {
      peeked.value = result;
      peekedKey.value = current;
      readKey.value = current;
    }
  } catch (failure) {
    if (failure instanceof Error && failure.name === "AbortError") return;
    peeked.value = undefined;
    peekedKey.value = undefined;
    error.value = message(failure, "The Console could not read this counter.");
  } finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
    }
  }
}

async function confirmReset(): Promise<void> {
  const target = peeked.value;
  const targetKey = peekedKey.value;
  if (!target || targetKey === undefined || resetting.value) return;
  resetting.value = true;
  try {
    const result = await resetConsoleRateLimit(props.base, target.name, targetKey);
    resetOpen.value = false;
    if (result.status === "reset") toast.show({ title: "Counter reset" });
    else toast.error(result.reason ?? "The provider could not reset this counter.");
    await peek();
  } catch (failure) {
    resetOpen.value = false;
    toast.error(message(failure, "The Console could not reset this counter."));
  } finally {
    resetting.value = false;
  }
}

function clearResult(): void {
  request?.abort();
  request = undefined;
  loading.value = false;
  peeked.value = undefined;
  peekedKey.value = undefined;
  error.value = undefined;
}

// Wait for both the catalog's selection and the restored key before reading the destination counter.
watch([() => props.name, readKey], ([name, current], [previousName]) => {
  // A successful peek writes its key to the URL; it already has the result.
  if (name === previousName && current !== undefined && current === peekedKey.value) return;
  clearResult();
  key.value = current ?? "";
  if (key.value) void peek();
}, { flush: "post" });
onMounted(() => {
  if (key.value) void peek();
});
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <ConsoleSection :level="3" title="Live counter">
    <form class="flex flex-wrap items-center gap-2" @submit.prevent="peek">
      <ConsoleInput
        v-model="key"
        class="w-full sm:w-72"
        placeholder="Key, for example a client IP or user ID"
        aria-label="Key to read"
        autocomplete="off"
        spellcheck="false"
      />
      <Button data-variant="outline" data-size="sm" type="submit" :disabled="(key === '') || loading" :aria-busy="loading || undefined"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-gauge" data-slot="leadingIcon" /><span data-slot="label">Peek</span></Button>
      <Button
        v-if="canReset"
        data-variant="ghost"
        data-color="error"
        data-size="sm"
        @click="resetOpen = true"
      >
        <Icon name="i-lucide-rotate-ccw" data-slot="leadingIcon" />
        <span data-slot="label">Reset</span>
      </Button>
    </form>
    <p v-if="error" class="text-[13px] text-error" role="alert">{{ error }}</p>
    <div v-else-if="peeked" aria-live="polite" class="grid gap-2">
      <div v-if="peeked.status === 'known'" class="overflow-x-auto">
        <table class="w-full text-left text-[13px]">
          <thead>
            <tr class="border-b border-default">
              <th class="h-8 whitespace-nowrap px-2 text-xs font-medium text-dimmed" scope="col">Policy</th>
              <th v-for="heading in ['Used', 'Remaining']" :key="heading" class="h-8 whitespace-nowrap px-2 text-right text-xs font-medium text-dimmed" scope="col">{{ heading }}</th>
              <th class="h-8 whitespace-nowrap px-2 text-xs font-medium text-dimmed" scope="col">Resets at</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="counter in peeked.counters" :key="`${counter.limit}/${counter.window}`" class="h-10 border-b border-default">
              <td class="px-2 py-1.5 tabular-nums">{{ counter.limit }} per {{ counter.window }}</td>
              <td class="px-2 py-1.5 text-right tabular-nums">{{ counter.used }}</td>
              <td class="px-2 py-1.5 text-right tabular-nums">{{ counter.remaining }}</td>
              <td class="px-2 py-1.5 tabular-nums">{{ expiry(counter.resetAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="text-[13px] text-muted">{{ peeked.status === "unused" ? "No counter" : peeked.status === "unsupported" ? "Counter not readable" : "Counter unknown" }}: {{ peeked.reason }}</p>
      <p v-if="peeked.status === 'known' && peeked.scope === 'process'" class="text-xs text-muted">The counter exists only in this server process.</p>
      <p class="text-xs text-dimmed">Provider: {{ peeked.provider }}</p>
    </div>

    <ConsoleConfirm v-model:open="resetOpen" title="Reset this counter?" confirm-label="Reset" destructive :loading="resetting" @confirm="confirmReset">
      <p>
        The counter of <span class="font-mono text-xs text-highlighted">{{ peeked?.key }}</span> for <span class="font-medium">{{ name }}</span> is deleted, so the next request starts a new window.
      </p>
    </ConsoleConfirm>
  </ConsoleSection>
</template>
