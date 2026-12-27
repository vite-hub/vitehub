import { useMounted } from "@vueuse/core";
import { defineComponent, h, ref, watch } from "vue";

export function formatElapsed(startedAt: string | undefined, now: Date | undefined): string | undefined {
  if (!startedAt || !now) return;
  const elapsed = now.getTime() - Date.parse(startedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  const seconds = Math.floor(elapsed / 1_000);
  const minutes = Math.floor(seconds / 60) % 60;
  const hours = Math.floor(seconds / 3_600);
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

export const LiveElapsed = defineComponent({
  name: "LiveElapsed",
  props: {
    startedAt: { required: true, type: String },
  },
  setup(props) {
    const mounted = useMounted();
    const now = ref<Date>();
    watch(mounted, (isMounted, _previous, onCleanup) => {
      now.value = isMounted ? new Date() : undefined;
      if (!isMounted) return;
      const timer = setInterval(() => { now.value = new Date(); }, 1_000);
      onCleanup(() => clearInterval(timer));
    }, { immediate: true });
    return () => {
      const elapsed = formatElapsed(props.startedAt, now.value);
      return elapsed ? h("time", { class: "vh-invocation-work__elapsed", datetime: props.startedAt }, elapsed) : null;
    };
  },
});

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
const cachedDateTimeFormats = new Map<string, Intl.DateTimeFormat>();

export function dateTimeFormat(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  if (cachedDateTimeFormatCtor !== Intl.DateTimeFormat) {
    cachedDateTimeFormatCtor = Intl.DateTimeFormat;
    cachedDateTimeFormats.clear();
  }
  let formatter = cachedDateTimeFormats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en", options);
    cachedDateTimeFormats.set(key, formatter);
  }
  return formatter;
}
