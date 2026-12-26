import { type App, type Component, defineComponent, h } from "vue";
import { DrawnIcon, isBuiltInFilledIcon } from "./drawn-icon-component.ts";

/** Read Nuxt Icon after app plugins run. Draw built-in MingCute icons without asking the app for a collection. */
export function nuxtIconComponent(app: App): Component {
  return defineComponent({
    name: "ViteHubNuxtIcon",
    inheritAttrs: false,
    props: { name: { default: "", type: String } },
    setup(props, { attrs }) {
      return () => {
        const icon = isBuiltInFilledIcon(props.name) ? DrawnIcon : app.component("Icon") ?? DrawnIcon;
        return h(icon, { ...attrs, name: props.name });
      };
    },
  });
}
