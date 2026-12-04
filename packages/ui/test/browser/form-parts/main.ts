import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "../../../../kit/src/styles/tokens.css";
import "./page.css";
import { createApp } from "vue";

import App from "./App.vue";

if (new URLSearchParams(location.search).get("theme") === "dark") document.documentElement.classList.add("dark");

createApp(App).mount("#app");
await document.fonts.ready;
Object.assign(window, { ready: true });
