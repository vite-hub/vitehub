import { defineComponent, h, type PropType } from "vue";
import { useRelativeTime, type RelativeTimeFormat, type RelativeTimeValue } from "../headless/relative-time.ts";

/** Stands in for `RelativeTime` in standalone builds, using a native `title` instead of `@ui-sdk/vue/tooltip`. */
export const RelativeTime = defineComponent({
  name: "RelativeTime",
  inheritAttrs: false,
  props: {
    at: { required: true, type: [Number, String, Date] as PropType<RelativeTimeValue> },
    format: { default: "long", type: String as PropType<RelativeTimeFormat> },
    locale: { default: "en", type: String },
    plain: { default: false, type: Boolean },
    threshold: { default: "3w", type: String },
  },
  setup(props, { attrs }) {
    const { time, tip } = useRelativeTime(() => ({
      at: props.at,
      format: props.format,
      includeTip: !props.plain,
      locale: props.locale,
      threshold: props.threshold,
    }));
    return () => {
      const current = time.value;
      if (!current) return h("time", { "data-slot": "relative-time", ...attrs }, String(props.at));
      return h(
        "time",
        {
          "data-slot": "relative-time",
          ...(props.plain || !tip.value ? {} : { title: tip.value }),
          ...attrs,
          "data-mode": current.mode,
          datetime: current.datetime,
        },
        current.label,
      );
    };
  },
});

export default RelativeTime;
