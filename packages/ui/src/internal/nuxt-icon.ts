import { type App, type Component, defineComponent, h } from "vue";
import { DrawnIcon, isBuiltInFilledIcon } from "../ui-sdk/stand-ins.ts";

/**
 * The icon component that the parts render in a Nuxt app: a `UIcon` that the app registered, else the `Icon` that
 * `@nuxt/icon` registers globally. Draw the built-in MingCute icons without asking a bare `Icon` to load a collection
 * the app may not have. It looks up the app component on each render, after every plugin, so the app's own `UIcon` wins.
 */
export function nuxtIconComponent(app: App): Component {
  return defineComponent({
    name: "ViteHubNuxtIcon",
    inheritAttrs: false,
    props: { name: { default: "", type: String } },
    setup(props, { attrs }) {
      return () => {
        const icon = app.component("UIcon") ?? (isBuiltInFilledIcon(props.name) ? DrawnIcon : app.component("Icon")) ?? DrawnIcon;
        return h(icon, { ...attrs, name: props.name });
      };
    },
  });
}
