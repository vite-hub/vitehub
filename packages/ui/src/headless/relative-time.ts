import { type App, computed, type ComputedRef, inject, onBeforeUnmount, onMounted, provide, type Ref, ref, shallowRef } from "vue";
import type { TimeDescription } from "../internal/describe-time.ts";
import { holdSharedNow, relativeNowKey, releaseSharedNow } from "../internal/relative-now.ts";
import { type RelativeTimeOptions, relativeTimeView } from "../internal/relative-time-core.ts";

export type { RelativeTimeFormat, RelativeTimeOptions, RelativeTimeValue } from "../internal/relative-time-core.ts";

/** The words of a `RelativeTime`, and its tooltip text once the reader's zone is known. */
export interface RelativeTimeState {
  time: ComputedRef<TimeDescription | undefined>;
  tip: ComputedRef<string | undefined>;
}

/**
 * Gives every `RelativeTime` below the clock that it counts from, in milliseconds. The server and the browser must
 * start from the same value, so the first render in the browser matches the HTML. The `vite-hub/ui/nuxt` module gives
 * one: the request time from the payload, then the browser clock every 30 s while the tab is visible. Call it in
 * `setup()`, or pass the `app` to call it from a plugin.
 */
export function provideRelativeNow(now: Readonly<Ref<number>>, app?: App): void {
  if (app) app.provide(relativeNowKey, now);
  else provide(relativeNowKey, now);
}

/** The shared clock from `provideRelativeNow` or the Nuxt plugin, if installed. */
export function injectRelativeNow() {
  return inject(relativeNowKey, undefined);
}

/**
 * The words of a moment that stay current: "5 minutes ago" while it is less than `threshold` away, then "Oct 12", or
 * "Oct 12, 2025" in another year. Until it mounts, a date is the UTC one, so the server and the first render in the
 * browser agree. Without a provided clock, it shows the date alone until the browser clock is known.
 */
export function useRelativeTime(options: () => RelativeTimeOptions): RelativeTimeState {
  const provided = injectRelativeNow();
  const fallback = shallowRef<Readonly<Ref<number>>>();
  const mounted = ref(false);
  onMounted(() => {
    if (!provided) fallback.value = holdSharedNow();
    mounted.value = true;
  });
  onBeforeUnmount(() => {
    if (fallback.value) releaseSharedNow();
  });

  const now = computed(() => provided?.value ?? fallback.value?.value);
  const view = computed(() => relativeTimeView(options(), now.value, mounted.value));
  return {
    time: computed(() => view.value.time),
    tip: computed(() => view.value.tip),
  };
}
