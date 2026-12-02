import { createViteHubUI } from "@vite-hub/ui";
import { createApp } from "vue";
import "./main.css";
import "@vite-hub/ui/styles.css";
import "./demo.css";
import { nuxtUIComponents } from "../nuxt-ui-components.ts";
import App from "./App.vue";

createApp(App).use(createViteHubUI({ components: nuxtUIComponents })).mount("#app");
