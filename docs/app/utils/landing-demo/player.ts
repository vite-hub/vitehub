import { useIntersectionObserver, usePreferredReducedMotion } from "@vueuse/core";
import type { MaybeRefOrGetter, Ref } from "vue";

export type DemoPlayState = "idle" | "playing" | "done";

export interface DemoPlayer {
  time: Readonly<Ref<number>>;
  state: Readonly<Ref<DemoPlayState>>;
  still: Readonly<Ref<boolean>>;
  replay: () => void;
}

export function useDemoPlayer(target: Readonly<Ref<HTMLElement | null>>, options: { times: MaybeRefOrGetter<number[]>; end: MaybeRefOrGetter<number>; continuous?: boolean }): DemoPlayer {
  const time = ref(Number.POSITIVE_INFINITY);
  const state = ref<DemoPlayState>("idle");
  const motion = usePreferredReducedMotion();
  const still = computed(() => motion.value === "reduce");
  const visible = ref(false);
  let started = false;
  let base = 0;
  let resumedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;

  const now = () => base + (performance.now() - resumedAt);

  function halt() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = undefined;
    frame = 0;
  }

  function finish() {
    halt();
    time.value = Number.POSITIVE_INFINITY;
    state.value = "done";
  }

  function tick() {
    const end = toValue(options.end);
    const t = now();
    if (t >= end) return finish();
    if (options.continuous) {
      time.value = t;
      frame = requestAnimationFrame(tick);
      return;
    }
    const next = toValue(options.times).find((at) => at > t);
    time.value = t;
    timer = setTimeout(tick, Math.max(0, (next ?? end) - t));
  }

  function resume() {
    if (state.value !== "playing" || timer || frame) return;
    resumedAt = performance.now();
    tick();
  }

  function pause() {
    if (state.value !== "playing") return;
    base = now();
    halt();
  }

  function replay() {
    if (still.value) return finish();
    halt();
    started = true;
    base = 0;
    time.value = 0;
    state.value = "playing";
    if (visible.value) resume();
  }

  useIntersectionObserver(target, ([entry]) => {
    visible.value = Boolean(entry?.isIntersecting);
    if (!visible.value) return pause();
    if (!started) replay();
    else resume();
  }, { threshold: 0.35 });

  watch(still, (reduce) => {
    if (reduce) finish();
  });

  onBeforeUnmount(halt);

  return { time, state, still, replay };
}
