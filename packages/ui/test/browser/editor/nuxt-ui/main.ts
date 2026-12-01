import "./main.css";

import UApp from "@nuxt/ui/components/App.vue";
import ui from "@nuxt/ui/vue-plugin";
import { createApp, h } from "vue";

import { createViteHubUI } from "../../../../src/config.ts";
import { nuxtUIComponents } from "../../nuxt-ui-components.ts";
import { EditorPage } from "../editor-page.ts";

createApp({ render: () => h(UApp, () => h(EditorPage)) }).use(ui).use(createViteHubUI({ components: nuxtUIComponents })).mount("#app");
