import { type App, type Component, defineComponent, h } from "vue";
import { DrawnIcon } from "../ui-sdk/stand-ins.ts";

/**
 * The icon component that the parts render in a Nuxt app: a `UIcon` that the app registered, else the `Icon` that
 * `@nuxt/icon` registers globally, which draws `appConfig.ui.icons` names such as `i-mingcute-add-line`. With neither,
 * the parts draw their Lucide icons. It looks up the app component on each render, after every plugin, so the app's own
 * `UIcon` wins.
 */
export function nuxtIconComponent(app: App): Component {
  return defineComponent({
    name: "ViteHubNuxtIcon",
    inheritAttrs: false,
    props: { name: { default: "", type: String } },
    setup(props, { attrs }) {
      return () => h(app.component("UIcon") ?? app.component("Icon") ?? DrawnIcon, { ...attrs, name: props.name });
    },
  });
}
