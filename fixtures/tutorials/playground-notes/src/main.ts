import { createViteHubUI } from "vite-hub/ui"
import { createApp } from "vue"

import App from "./App.vue"
import "./style.css"

createApp(App).use(createViteHubUI()).mount("#app")
