import { defineConfig } from "vite-plus"

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/presence.ts", "src/document.ts"],
    dts: true,
    outExtensions: () => ({ dts: ".d.ts", js: ".js" }),
  },
})
