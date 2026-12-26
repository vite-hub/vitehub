import { defineComponent, h } from "vue";
import { filledIcons, lucideStroke } from "./icon-shapes.ts";
import { uiSdkIcons } from "../ui-sdk/icons.ts";

export function isBuiltInFilledIcon(name: string): boolean {
  return filledIcons.has(name);
}

/** The Lucide and MingCute icons that the parts draw themselves. Other names draw nothing. */
export const DrawnIcon = defineComponent({
  name: "ViteHubDrawnIcon",
  inheritAttrs: false,
  props: { name: { default: "", type: String } },
  setup(props, { attrs }) {
    return () => {
      const path = filledIcons.get(props.name);
      const paint = path ? { fill: "currentColor" } : lucideStroke;
      return h("svg", { ...paint, "aria-hidden": "true", ...attrs, height: "1em", viewBox: "0 0 24 24", width: "1em" },
        path ? h("path", { d: path }) : uiSdkIcons[props.name]?.map(([tag, shape]) => h(tag, shape)));
    };
  },
});
