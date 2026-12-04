import { createViteHubUI } from "@vite-hub/ui";
import { createApp } from "vue";
import "./main.css";
import "@vite-hub/ui/styles.css";
import "./demo.css";
import App from "./App.vue";

createApp(App).use(createViteHubUI()).mount("#app");
