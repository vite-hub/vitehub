import { defineAsyncComponent } from "vue";

const diffs = () => import("@vite-hub/ui/diffs");

export const PierreCodeView = defineAsyncComponent(() => diffs().then((module) => module.PierreCodeView));
export const PierreDiff = defineAsyncComponent(() => diffs().then((module) => module.PierreDiff));
export const PierreFile = defineAsyncComponent(() => diffs().then((module) => module.PierreFile));
export const PierreUnresolvedFile = defineAsyncComponent(() => diffs().then((module) => module.PierreUnresolvedFile));
