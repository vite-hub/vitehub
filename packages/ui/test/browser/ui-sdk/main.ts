import "./styles.css";

import { createApp } from "vue";

import { createViteHubUI } from "../../../src/config.ts";
import { Parts } from "./parts.ts";

createApp(Parts).use(createViteHubUI()).mount("#app");
