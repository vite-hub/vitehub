// Each case as kit markup on the kit family, with no Nuxt UI. `?theme=dark` sets `.dark` on `<html>`.
import { addCollection } from "@iconify/vue";
import lucide from "@iconify-json/lucide/icons.json";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createApp, h } from "vue";

import { cases } from "./cases.ts";
import "./kit.css";
import { render } from "./kit.ts";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");

addCollection(lucide);

const blocks = new Set(["alert", "empty", "card"]);
createApp({
  render: () => h("main", { class: "cases" }, cases.map(item =>
    h("div", { class: "case", "data-case": item.id, "data-part": item.part, "data-block": blocks.has(item.part) ? "" : undefined }, [render(item)]))),
}).mount("#app");
await document.fonts.ready;
Object.assign(window, { ready: true });
