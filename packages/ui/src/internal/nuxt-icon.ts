import type { App } from "vue";
import type { ViteHubUIComponents } from "./ui-components.ts";

/**
 * The `UIcon` that the parts render in a Nuxt app: a `UIcon` that the app registered, else the `Icon` that `@nuxt/icon`
 * registers globally, which draws `appConfig.ui.icons` names such as `i-mingcute-add-line`. With neither, the parts
 * keep the ui-sdk stand-in. The getter runs when a part sets up, after every plugin, so the app's own `UIcon` wins.
 */
export function nuxtIconComponents(app: App): ViteHubUIComponents {
  return {
    get UIcon() {
      return app.component("UIcon") ?? app.component("Icon");
    },
  };
}
