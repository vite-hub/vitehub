import "./styles.css";

import { createApp } from "vue";

import { createViteHubUI } from "../../../../src/config.ts";
import { EditorPage } from "../editor-page.ts";

createApp(EditorPage).use(createViteHubUI()).mount("#app");
